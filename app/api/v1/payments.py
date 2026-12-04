"""Покупка коинов за деньги: витрина оператора, уведомления Freedom Pay и настройка пакетов.

docs/COIN_PURCHASE.md. Данные карты вводятся только на странице Freedom Pay; Puls получает
лишь итог платежа с проверенной подписью.
"""
from __future__ import annotations

import hmac
import logging
import re
from html import escape
from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request, status
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from sqlalchemy import func, select

from app.core.config import settings
from app.core.deps import CurrentUser, HeadUser, PaginationDep, SessionDep, StaffUser
from app.core.errors import ConflictError, NotFoundError
from app.models.payment import CoinOrder, CoinOrderStatus, CoinPackage
from app.models.user import User
from app.schemas.coin_purchase import (
    CoinOrderAdminOut,
    CoinOrderCreate,
    CoinOrderOut,
    CoinPackageCreate,
    CoinPackageOut,
    CoinPackageUpdate,
    CoinShopOut,
)
from app.schemas.common import Page
from app.services import coin_purchase, freedompay
from app.services.rules import get_rules, write_audit

logger = logging.getLogger(__name__)
router = APIRouter(tags=["Покупка коинов"])


def _order_out(order: CoinOrder) -> CoinOrderOut:
    out = CoinOrderOut.model_validate(order)
    if order.status != CoinOrderStatus.PENDING:
        out.redirect_url = None
    return out


# --------------------------------------------------------------------------- #
# Оператор
# --------------------------------------------------------------------------- #


@router.get("/shop/coins", response_model=CoinShopOut, summary="Пакеты коинов и мои заказы")
async def coin_shop(session: SessionDep, user: CurrentUser) -> CoinShopOut:
    orders = await session.scalars(
        select(CoinOrder)
        .where(CoinOrder.user_id == user.id)
        .order_by(CoinOrder.created_at.desc(), CoinOrder.id.desc())
        .limit(10)
    )
    rules = await get_rules(session)
    return CoinShopOut(
        enabled=coin_purchase.provider() is not None,
        provider=coin_purchase.provider(),
        testing=coin_purchase.testing(),
        can_buy=coin_purchase.can_buy(user),
        coin_rate_tenge=rules.coin_rate_tenge,
        packages=[CoinPackageOut.model_validate(p) for p in await coin_purchase.packages(session)],
        orders=[_order_out(order) for order in orders],
    )


@router.post(
    "/shop/coins/orders",
    response_model=CoinOrderOut,
    status_code=status.HTTP_201_CREATED,
    summary="Начать оплату пакета коинов",
)
async def start_order(
    request: Request, session: SessionDep, user: CurrentUser, payload: CoinOrderCreate
) -> CoinOrderOut:
    """Создаёт заказ и возвращает ``redirect_url`` - страницу оплаты."""
    order = await coin_purchase.create_order(
        session, user, payload.package_id, api_base=_api_base(request), web_base=_web_base(request)
    )
    return _order_out(order)


_ORIGIN = re.compile(r"^https?://[A-Za-z0-9.-]+(?::\d{1,5})?$")


def _api_base(request: Request) -> str:
    """Публичный адрес API: из настроек, иначе - по запросу за прокси (Render, Caddy)."""
    if settings.PUBLIC_API_URL:
        return settings.PUBLIC_API_URL.rstrip("/")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    headers = request.headers
    host = headers.get("x-forwarded-host") or headers.get("host") or request.url.netloc
    return f"{proto}://{host}"


def _web_base(request: Request) -> str:
    """Куда вернуть оператора: из настроек, иначе - на сайт, с которого он пришёл (Origin)."""
    if settings.PUBLIC_WEB_URL:
        return settings.PUBLIC_WEB_URL.rstrip("/")
    origin = request.headers.get("origin", "")
    allowed = settings.CORS_ORIGINS
    if _ORIGIN.match(origin) and ("*" in allowed or origin in allowed):
        return origin
    return _api_base(request)


@router.get("/shop/coins/orders/{public_id}", response_model=CoinOrderOut, summary="Статус заказа")
async def order_status(session: SessionDep, user: CurrentUser, public_id: str) -> CoinOrderOut:
    order = await coin_purchase.order_for(session, user, public_id)
    return _order_out(await coin_purchase.refresh(session, order))


# --------------------------------------------------------------------------- #
# Freedom Pay: уведомление о результате (сервер - серверу, без входа в Puls)
# --------------------------------------------------------------------------- #


def _xml(body: str, code: int = 200) -> Response:
    return Response(content=body, media_type="application/xml", status_code=code)


@router.post(
    f"/payments/freedompay/{freedompay.RESULT_SCRIPT}",
    include_in_schema=False,
)
async def freedompay_result(request: Request, session: SessionDep) -> Response:
    """
    Итог платежа от Freedom Pay. Подпись проверяется секретным ключом; без неё запрос
    отклоняется кодом 400. Freedom Pay повторяет уведомление, пока не получит ответ,
    поэтому повтор отвечает тем же и ничего не зачисляет второй раз.
    """
    if coin_purchase.provider() != coin_purchase.FREEDOMPAY:
        return _xml(freedompay.reply("error", "Приём платежей выключен"), 503)
    form = await request.form()
    params = {key: str(value) for key, value in form.items()}
    if not freedompay.verify(freedompay.RESULT_SCRIPT, params):
        logger.warning("Freedom Pay: уведомление с неверной подписью отклонено")
        return _xml(freedompay.reply("error", "Неверная подпись"), 400)
    order = await coin_purchase.by_public_id(session, params.get("pg_order_id", ""))
    if order is None:
        return _xml(freedompay.reply("rejected", "Заказ не найден"))
    paid = params.get("pg_result") == "1"
    accepted, note = await coin_purchase.settle(
        session,
        order,
        paid=paid,
        amount=params.get("pg_amount"),
        currency=params.get("pg_currency"),
        payment_id=params.get("pg_payment_id"),
        testing_payment=params.get("pg_testing_mode") == "1",
        reason=params.get("pg_failure_description") or None,
        source="callback",
    )
    await session.commit()
    if paid and not accepted:
        # Деньги списаны, но платёж не подходит заказу: просим Freedom Pay вернуть их.
        logger.warning("Freedom Pay: платёж по заказу %s отклонён: %s", order.id, note)
        return _xml(freedompay.reply("rejected", note))
    return _xml(freedompay.reply("ok", note))


# --------------------------------------------------------------------------- #
# Демо-оплата (PAYMENTS_PROVIDER=demo): своя страница оплаты, деньги не списываются
# --------------------------------------------------------------------------- #


async def _demo_order(session: SessionDep, public_id: str, key: str) -> CoinOrder:
    order = await coin_purchase.by_public_id(session, public_id)
    if (
        order is None
        or order.provider != coin_purchase.DEMO
        or not hmac.compare_digest(key, coin_purchase.demo_token(order))
    ):
        raise NotFoundError("Страница оплаты не найдена")
    return order


def _return_url(order: CoinOrder) -> str:
    url = str((order.meta or {}).get("return_url") or "")
    if url.startswith(("https://", "http://", "/")):
        return url
    return f"{(settings.PUBLIC_WEB_URL or '').rstrip('/')}/shop/coins?order={order.public_id}"


_DEMO_STYLE = """
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;
padding:24px 16px;color:#14171f;
font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
background:linear-gradient(160deg,#eef2f8,#e3e9f3)}
main{width:100%;max-width:440px;background:#fff;border-radius:20px;box-shadow:0 18px 50px #1a243a1f;
overflow:hidden}
header{display:flex;align-items:center;justify-content:space-between;padding:18px 24px;
border-bottom:1px solid #eceff4}
.brand{font-weight:800;font-size:18px;letter-spacing:-.01em}
.brand span{color:#6b7280;font-weight:600}
.pill{font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;background:#fff4d6;
color:#8a5a00}
.order{padding:20px 24px 6px}.order small{color:#6b7280;font-size:13px}
.sum{font-size:34px;font-weight:800;letter-spacing:-.02em;margin:2px 0}.what{color:#374151}
.note{margin:14px 24px 0;padding:10px 12px;border-radius:12px;background:#f3f6fb;color:#374151;
font-size:13.5px}
form{padding:18px 24px 24px;display:grid;gap:14px}
label{display:grid;gap:6px;font-size:13px;font-weight:600;color:#4b5563}
.card{display:grid;gap:12px;padding:16px;border-radius:16px;
background:linear-gradient(135deg,#1f2a44,#36507e);color:#fff}
.card label{color:#c9d4ea}.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.card input{width:100%;font:inherit;font-size:16px;letter-spacing:.04em;padding:10px 12px;
border-radius:10px;border:1px solid #ffffff33;background:#ffffff14;color:#fff}
fieldset{border:0;margin:0;padding:0;display:grid;gap:8px}
legend{font-size:13px;font-weight:600;color:#4b5563;margin-bottom:6px}
.opt{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1.5px solid #e5e7eb;
border-radius:12px;font-size:15px;font-weight:500;color:#14171f;cursor:pointer}
.opt:has(input:checked){border-color:#2563eb;background:#eff4ff}
button{font:inherit;font-weight:700;font-size:16px;padding:14px;border-radius:12px;border:0;
background:#2563eb;color:#fff;cursor:pointer}button:disabled{opacity:.7;cursor:wait}
.ghost{background:transparent;color:#4b5563;font-weight:600;padding:8px}
.done{padding:24px;display:grid;gap:14px}.done a{text-align:center;text-decoration:none;
font-weight:700;padding:14px;border-radius:12px;background:#2563eb;color:#fff}
footer{padding:0 24px 20px;color:#9ca3af;font-size:12px;text-align:center}
"""


@router.get("/payments/demo/{public_id}", include_in_schema=False, response_class=HTMLResponse)
async def demo_checkout(session: SessionDep, public_id: str, key: str = "") -> HTMLResponse:
    """Демо-страница оплаты: выглядит как платёжная форма, но данные карты не принимает."""
    order = await _demo_order(session, public_id, key)
    amount = f"{order.amount_tenge:,}".replace(",", "\u00a0")
    back = escape(_return_url(order))
    if order.status != CoinOrderStatus.PENDING:
        state = "Оплачен" if order.status == CoinOrderStatus.PAID else "Не оплачен"
        body = (
            f'<div class="done"><p>Этот заказ уже обработан: <b>{state}</b>.</p>'
            f'<a href="{back}">Вернуться в Puls</a></div>'
        )
    else:
        body = f"""<p class="note">Демо-оплата: деньги не списываются. Настоящую карту вводить
не нужно — данные демо-карты уже заполнены и никуда не отправляются.</p>
<form method="post" id="pay">
<input type="hidden" name="key" value="{escape(key)}">
<div class="card" aria-label="Демо-карта">
<label>Номер карты<input value="4242 4242 4242 4242" readonly autocomplete="off"></label>
<div class="row"><label>Срок<input value="12/30" readonly autocomplete="off"></label>
<label>CVC<input value="•••" readonly autocomplete="off"></label></div>
</div>
<fieldset><legend>Чем закончится оплата</legend>
<label class="opt"><input type="radio" name="result" value="paid" checked>
Банк одобрил платёж</label>
<label class="opt"><input type="radio" name="result" value="declined"> Банк отклонил платёж</label>
</fieldset>
<button type="submit" id="go">Оплатить {amount} ₸</button>
<button type="submit" name="action" value="cancel" class="ghost" formnovalidate>
Отменить и вернуться в Puls</button>
</form>
<script>document.getElementById("pay").addEventListener("submit",function(e){{
var go=document.getElementById("go");if(e.submitter===go){{go.disabled=true;
go.textContent="Обрабатываем платёж…";}}}});</script>"""
    return HTMLResponse(f"""<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Оплата коинов · Puls</title>
<style>{_DEMO_STYLE}</style></head><body><main>
<header><div class="brand">Puls <span>· оплата</span></div><span class="pill">ДЕМО</span></header>
<div class="order"><small>К оплате</small><div class="sum">{amount} ₸</div>
<div class="what">{order.coins} коинов на баланс Puls</div></div>
{body}
<footer>В боевом режиме здесь будет защищённая страница Freedom Pay.</footer>
</main></body></html>""")


@router.post("/payments/demo/{public_id}", include_in_schema=False)
async def demo_checkout_submit(request: Request, session: SessionDep, public_id: str) -> Response:
    form = await request.form()
    order = await _demo_order(session, public_id, str(form.get("key", "")))
    # «Отменить» is its own button; otherwise the chosen outcome of the demo card decides.
    result = "cancelled" if form.get("action") == "cancel" else str(form.get("result") or "paid")
    if order.status == CoinOrderStatus.PENDING:
        paid = result == "paid"
        reason = None if paid else (
            "Банк отклонил платёж (демо)" if result == "declined" else "Оплата отменена"
        )
        await coin_purchase.settle(
            session, order, paid=paid, amount=str(order.amount_tenge), currency="KZT",
            payment_id=f"demo-{order.id}", testing_payment=True, reason=reason, source="demo",
        )
        await session.commit()
    return RedirectResponse(_return_url(order), status.HTTP_303_SEE_OTHER)


# --------------------------------------------------------------------------- #
# Руководитель: пакеты и оплаты
# --------------------------------------------------------------------------- #


@router.get(
    "/admin/shop/coin-packages", response_model=list[CoinPackageOut], summary="Пакеты коинов"
)
async def admin_packages(session: SessionDep, _: StaffUser) -> list[CoinPackage]:
    return await coin_purchase.packages(session, active_only=False)


@router.post(
    "/admin/shop/coin-packages",
    response_model=CoinPackageOut,
    status_code=status.HTTP_201_CREATED,
    summary="Добавить пакет коинов",
)
async def create_package(
    session: SessionDep, actor: HeadUser, payload: CoinPackageCreate
) -> CoinPackage:
    if await session.scalar(select(CoinPackage.id).where(CoinPackage.code == payload.code)):
        raise ConflictError("Пакет с таким кодом уже есть")
    package = CoinPackage(**payload.model_dump())
    session.add(package)
    await session.flush()
    await write_audit(
        session, actor_id=actor.id, action="coin_package.create", entity_type="coin_package",
        entity_id=package.id, payload={"after": payload.model_dump()},
    )
    await session.commit()
    await session.refresh(package)
    return package


@router.patch(
    "/admin/shop/coin-packages/{package_id}",
    response_model=CoinPackageOut,
    summary="Изменить пакет коинов",
)
async def update_package(
    session: SessionDep, actor: HeadUser, package_id: int, payload: CoinPackageUpdate
) -> CoinPackage:
    package = await session.get(CoinPackage, package_id)
    if package is None:
        raise NotFoundError("Пакет не найден")
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    before = {key: getattr(package, key) for key in changes}
    for key, value in changes.items():
        setattr(package, key, value)
    await session.flush()
    await write_audit(
        session, actor_id=actor.id, action="coin_package.update", entity_type="coin_package",
        entity_id=package.id, payload={"before": before, "after": changes},
    )
    await session.commit()
    await session.refresh(package)
    return package


@router.get(
    "/admin/shop/coin-orders",
    response_model=Page[CoinOrderAdminOut],
    summary="Оплаты коинов",
)
async def admin_orders(
    session: SessionDep,
    _: HeadUser,
    pagination: PaginationDep,
    status_filter: Annotated[
        Literal["pending", "paid", "failed"] | None, Query(alias="status")
    ] = None,
) -> Page[CoinOrderAdminOut]:
    conditions = [CoinOrder.status == status_filter] if status_filter else []
    total = await session.scalar(select(func.count(CoinOrder.id)).where(*conditions)) or 0
    rows = await session.execute(
        select(CoinOrder, User.full_name)
        .join(User, User.id == CoinOrder.user_id)
        .where(*conditions)
        .order_by(CoinOrder.created_at.desc(), CoinOrder.id.desc())
        .offset(pagination.offset)
        .limit(pagination.size)
    )
    items = []
    for order, name in rows:
        item = CoinOrderAdminOut.model_validate(
            {**_order_out(order).model_dump(), "id": order.id, "user_id": order.user_id,
             "full_name": name, "provider": order.provider,
             "provider_payment_id": order.provider_payment_id}
        )
        items.append(item)
    return Page.build(items, int(total), pagination.page, pagination.size)
