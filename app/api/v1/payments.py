"""Покупка коинов за деньги: витрина оператора, уведомления Freedom Pay и настройка пакетов.

docs/COIN_PURCHASE.md. Данные карты вводятся только на странице Freedom Pay; Puls получает
лишь итог платежа с проверенной подписью.
"""
from __future__ import annotations

import hmac
import logging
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
    session: SessionDep, user: CurrentUser, payload: CoinOrderCreate
) -> CoinOrderOut:
    """Создаёт заказ и возвращает ``redirect_url`` - страницу оплаты платёжной системы."""
    order = await coin_purchase.create_order(session, user, payload.package_id)
    return _order_out(order)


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
# Учебная страница оплаты (PAYMENTS_PROVIDER=test, только при DEBUG)
# --------------------------------------------------------------------------- #


async def _test_order(session: SessionDep, public_id: str, key: str) -> CoinOrder:
    order = await coin_purchase.by_public_id(session, public_id)
    if (
        coin_purchase.provider() != coin_purchase.TEST
        or order is None
        or order.provider != coin_purchase.TEST
        or not hmac.compare_digest(key, coin_purchase.test_token(order))
    ):
        raise NotFoundError("Страница оплаты не найдена")
    return order


@router.get("/payments/test/{public_id}", include_in_schema=False, response_class=HTMLResponse)
async def test_checkout(session: SessionDep, public_id: str, key: str = "") -> HTMLResponse:
    order = await _test_order(session, public_id, key)
    amount = f"{order.amount_tenge:,}".replace(",", "\u00a0")
    done = order.status != CoinOrderStatus.PENDING
    buttons = (
        f'<p class="note">Заказ уже обработан: {escape(order.status)}.</p>'
        if done
        else '<button name="result" value="paid">Оплатить</button>'
        '<button name="result" value="failed" class="ghost">Отказаться</button>'
    )
    return HTMLResponse(f"""<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Учебная оплата</title>
<style>body{{font:16px/1.5 system-ui,sans-serif;background:#eef2f7;margin:0;display:grid;
place-items:center;min-height:100vh}}main{{background:#fff;border-radius:16px;padding:28px;
max-width:380px;width:calc(100% - 32px);box-shadow:0 10px 30px #0001}}
h1{{font-size:20px;margin:0 0 8px}}.sum{{font-size:32px;font-weight:700;margin:12px 0}}
.warn{{background:#fff4d6;border-radius:10px;padding:10px 12px;font-size:14px}}
form{{display:grid;gap:10px;margin-top:18px}}button{{font:inherit;font-weight:600;padding:12px;
border-radius:10px;border:0;background:#2563eb;color:#fff;cursor:pointer}}
button.ghost{{background:#e5e7eb;color:#111}}.note{{color:#555}}</style></head><body><main>
<h1>Учебная страница оплаты</h1>
<p class="warn">Это не настоящая оплата: деньги не списываются.
Страница работает только в режиме разработки.</p>
<div class="sum">{amount} ₸</div><p>{order.coins} коинов для Puls</p>
<form method="post"><input type="hidden" name="key" value="{escape(key)}">{buttons}</form>
</main></body></html>""")


@router.post("/payments/test/{public_id}", include_in_schema=False)
async def test_checkout_submit(request: Request, session: SessionDep, public_id: str) -> Response:
    form = await request.form()
    order = await _test_order(session, public_id, str(form.get("key", "")))
    if order.status == CoinOrderStatus.PENDING:
        paid = form.get("result") == "paid"
        await coin_purchase.settle(
            session, order, paid=paid, amount=str(order.amount_tenge), currency="KZT",
            payment_id=f"test-{order.id}", testing_payment=True,
            reason=None if paid else "Оплата отменена", source="test",
        )
        await session.commit()
    base = (settings.PUBLIC_WEB_URL or "").rstrip("/")
    return RedirectResponse(f"{base}/shop/coins?order={order.public_id}", status.HTTP_303_SEE_OTHER)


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
