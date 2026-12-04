"""
Покупка коинов за деньги (docs/COIN_PURCHASE.md).

Оператор выбирает пакет, Puls создаёт заказ и отправляет его на страницу оплаты Freedom Pay.
Коины зачисляются только по подтверждению платёжной системы - уведомлению с проверенной
подписью или ответу на запрос статуса - одной операцией журнала с ключом ``coin_order:{id}``:
повторное уведомление, запрос статуса и уведомление вместе ничего не удваивают.

Купленные коины тратятся как обычные, но не считаются заработком: не поднимают уровень,
не дают достижений и не входят в доход оператора (services/coins.py, ``NOT_EARNED``).
"""
from __future__ import annotations

import hmac
import secrets
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.errors import ConflictError, NotFoundError, PermissionDeniedError
from app.db.base import utcnow
from app.models.enums import Role, TxType
from app.models.payment import CoinOrder, CoinOrderStatus, CoinPackage
from app.models.progress import Notification
from app.models.user import User
from app.services import coins as coins_service
from app.services import freedompay

FREEDOMPAY = "freedompay"
DEMO = "demo"
#: Не больше стольких неоплаченных заказов у оператора за час: защита от случайных повторов.
PENDING_PER_HOUR = 5
#: Статус у Freedom Pay спрашиваем не чаще, чем раз в столько секунд на заказ.
CHECK_EVERY = timedelta(seconds=10)
#: Сколько ждать после срока оплаты, прежде чем считать неоплаченный заказ просроченным.
GRACE = timedelta(minutes=5)
EXPIRED = "Время на оплату истекло"

DEFAULT_PACKAGES: tuple[dict, ...] = (
    {"code": "coins_100", "title": "Старт", "coins": 100, "price_tenge": 500, "sort_order": 10},
    {"code": "coins_550", "title": "Выгодный", "coins": 550, "price_tenge": 2500, "sort_order": 20},
    {
        "code": "coins_1200", "title": "Максимум", "coins": 1200, "price_tenge": 5000,
        "sort_order": 30,
    },
)


def provider() -> str | None:
    """Через что принимаем оплату сейчас; ``None`` - покупка выключена."""
    kind = settings.PAYMENTS_PROVIDER
    if kind == DEMO:
        # Демо-оплата: своя страница оплаты, коины зачисляются без денег (docs/COIN_PURCHASE.md).
        return DEMO
    if kind == FREEDOMPAY:
        return FREEDOMPAY if freedompay.configured() else None
    return None


def testing() -> bool:
    kind = provider()
    return kind == DEMO or (kind == FREEDOMPAY and settings.FREEDOMPAY_TESTING_MODE)


def can_buy(user: User) -> bool:
    return user.role == Role.OPERATOR


def _aware(moment: datetime | None) -> datetime | None:
    # SQLite returns naive datetimes; they are stored in UTC.
    return moment.replace(tzinfo=UTC) if moment and moment.tzinfo is None else moment


def demo_token(order: CoinOrder) -> str:
    """Ключ демо-страницы оплаты: открыть её может только тот, кому её выдали."""
    message = f"coin-order-demo:{order.public_id}".encode()
    return hmac.new(settings.SECRET_KEY.encode(), message, "sha256").hexdigest()[:32]


async def packages(session: AsyncSession, *, active_only: bool = True) -> list[CoinPackage]:
    query = select(CoinPackage).order_by(CoinPackage.sort_order, CoinPackage.price_tenge)
    if active_only:
        query = query.where(CoinPackage.is_active.is_(True))
    return list(await session.scalars(query))


async def create_order(
    session: AsyncSession, user: User, package_id: int, *, api_base: str, web_base: str
) -> CoinOrder:
    """
    Создаёт заказ и страницу оплаты. Коины не зачисляются, пока платёж не подтверждён.

    ``api_base`` и ``web_base`` - публичные адреса API и сайта (без косой черты в конце):
    по ним строятся страница оплаты и адрес возврата оператора.
    """
    kind = provider()
    if kind is None:
        raise ConflictError("Покупка коинов пока не подключена", code="payments_disabled")
    if not can_buy(user):
        raise PermissionDeniedError("Покупать коины могут только операторы")
    package = await session.get(CoinPackage, package_id)
    if package is None or not package.is_active:
        raise NotFoundError("Этот пакет коинов больше не продаётся. Обновите страницу.")
    recent = await session.scalar(
        select(func.count(CoinOrder.id)).where(
            CoinOrder.user_id == user.id,
            CoinOrder.status == CoinOrderStatus.PENDING,
            CoinOrder.created_at >= utcnow() - timedelta(hours=1),
        )
    )
    if (recent or 0) >= PENDING_PER_HOUR:
        raise ConflictError(
            "Слишком много неоплаченных заказов. Завершите начатую оплату"
            " или попробуйте через час.",
            code="too_many_orders",
        )

    order = CoinOrder(
        public_id=secrets.token_hex(16),
        user_id=user.id,
        package_id=package.id,
        coins=package.coins,
        amount_tenge=package.price_tenge,
        status=CoinOrderStatus.PENDING,
        provider=kind,
        testing=testing(),
    )
    session.add(order)
    await session.flush()
    return_url = f"{web_base}/shop/coins?order={order.public_id}"
    order.meta = {"return_url": return_url}

    if kind == DEMO:
        order.redirect_url = (
            f"{api_base}{settings.API_V1_PREFIX}/payments/demo/{order.public_id}"
            f"?key={demo_token(order)}"
        )
    else:
        try:
            started = await freedompay.init_payment(
                order_id=order.public_id,
                amount_tenge=order.amount_tenge,
                description=f"Puls: {order.coins} коинов",
                user_id=user.id,
                email=user.email,
                phone=user.phone,
                return_url=return_url,
            )
        except freedompay.FreedomPayError as exc:
            order.status = CoinOrderStatus.FAILED
            order.failure_reason = str(exc)
            await session.commit()
            raise ConflictError(str(exc), code="payment_unavailable") from exc
        order.provider_payment_id = started.payment_id
        order.redirect_url = started.redirect_url
    await session.commit()
    return order


async def _locked(session: AsyncSession, order_id: int) -> CoinOrder:
    query = select(CoinOrder).where(CoinOrder.id == order_id)
    if not settings.is_sqlite:
        query = query.with_for_update()
    order = await session.scalar(query.execution_options(populate_existing=True))
    assert order is not None
    return order


def _same_amount(order: CoinOrder, amount: str | None) -> bool:
    try:
        return Decimal(str(amount)) == Decimal(order.amount_tenge)
    except (InvalidOperation, ValueError):
        return False


async def settle(
    session: AsyncSession,
    order: CoinOrder,
    *,
    paid: bool,
    amount: str | None = None,
    currency: str | None = None,
    payment_id: str | None = None,
    testing_payment: bool = False,
    reason: str | None = None,
    source: str,
) -> tuple[bool, str]:
    """
    Записывает результат платежа. Возвращает (принят ли платёж, пояснение).

    Оплата зачисляется один раз, даже если заказ уже считался неудачным: деньги списаны,
    значит коины положены. Сумма, валюта и режим проверяются по самому заказу.
    """
    order = await _locked(session, order.id)
    if order.status == CoinOrderStatus.PAID:
        return True, "Платёж уже зачислен"
    meta = dict(order.meta or {})
    meta[source] = {
        "paid": paid,
        "amount": amount,
        "currency": currency,
        "payment_id": payment_id,
        "testing": testing_payment,
        "reason": reason,
        "at": utcnow().isoformat(),
    }
    order.meta = meta
    if payment_id:
        order.provider_payment_id = payment_id

    if not paid:
        if order.status == CoinOrderStatus.PENDING:
            order.status = CoinOrderStatus.FAILED
            order.failure_reason = reason or "Оплата не прошла"
        await session.flush()
        return False, order.failure_reason or "Оплата не прошла"

    problem = None
    if not _same_amount(order, amount) or (currency or "KZT") != "KZT":
        problem = (
            f"Сумма платежа {amount} {currency} не совпадает с заказом {order.amount_tenge} KZT"
        )
    elif testing_payment and not order.testing:
        problem = "Тестовый платёж не оплачивает настоящий заказ"
    if problem:
        order.status = CoinOrderStatus.FAILED
        order.failure_reason = problem
        await session.flush()
        return False, problem

    transaction = await coins_service.post_transaction(
        session,
        user_id=order.user_id,
        amount=order.coins,
        tx_type=TxType.COIN_PURCHASE,
        reason=f"Покупка {order.coins} коинов за {order.amount_tenge} ₸",
        idempotency_key=f"coin_order:{order.id}",
        meta={"order": order.public_id, "tenge": order.amount_tenge, "testing": order.testing},
        evaluate_achievements=False,
    )
    order.status = CoinOrderStatus.PAID
    order.paid_at = utcnow()
    order.failure_reason = None
    if transaction is not None:
        order.transaction_id = transaction.id
    session.add(Notification(
        user_id=order.user_id,
        title="Коины зачислены",
        body=f"+{order.coins} коинов за {order.amount_tenge} ₸. Спасибо за покупку!",
        kind="coins",
        link="/wallet",
    ))
    await session.flush()
    return True, "Платёж зачислен"


async def refresh(session: AsyncSession, order: CoinOrder) -> CoinOrder:
    """
    Досрочно узнаёт итог ожидающего заказа у Freedom Pay: уведомление может прийти позже
    возврата оператора на сайт или не дойти совсем. Просроченный заказ закрывается.
    """
    if order.status != CoinOrderStatus.PENDING:
        return order
    now = utcnow()
    deadline = _aware(order.created_at) + timedelta(seconds=freedompay.LIFETIME_SECONDS) + GRACE
    expired = deadline < now
    if order.provider == FREEDOMPAY:
        checked = _aware(order.checked_at)
        if checked is not None and now - checked < CHECK_EVERY:
            return order
        order.checked_at = now
        try:
            data = await freedompay.status(order.public_id)
        except freedompay.FreedomPayError:
            data = {}
        state = data.get("pg_payment_status")
        if state == "success":
            await settle(
                session, order, paid=True, amount=data.get("pg_amount"),
                currency=data.get("pg_currency"), payment_id=data.get("pg_payment_id"),
                testing_payment=data.get("pg_testing_mode") == "1", source="status",
            )
        elif state == "error":
            await settle(
                session, order, paid=False, payment_id=data.get("pg_payment_id"),
                reason=data.get("pg_failure_description") or "Оплата не прошла", source="status",
            )
        elif expired:
            await settle(session, order, paid=False, reason=EXPIRED, source="status")
    elif expired:
        await settle(session, order, paid=False, reason=EXPIRED, source="status")
    await session.commit()
    await session.refresh(order)
    return order


async def order_for(session: AsyncSession, user: User, public_id: str) -> CoinOrder:
    order = await session.scalar(
        select(CoinOrder).where(CoinOrder.public_id == public_id, CoinOrder.user_id == user.id)
    )
    if order is None:
        raise NotFoundError("Заказ не найден")
    return order


async def by_public_id(session: AsyncSession, public_id: str) -> CoinOrder | None:
    return await session.scalar(select(CoinOrder).where(CoinOrder.public_id == public_id))
