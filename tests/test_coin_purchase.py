"""Покупка коинов за деньги через Freedom Pay (docs/COIN_PURCHASE.md).

Freedom Pay подменён транспортом httpx: он проверяет подпись каждого запроса Puls и отвечает
подписанным XML, как настоящая платёжная система.
"""

from __future__ import annotations

import types
from urllib.parse import parse_qsl

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import func, select

from app.core.config import settings
from app.db.session import SessionLocal
from app.models.coin import CoinTransaction
from app.models.enums import Role, TxType
from app.models.payment import CoinOrder, CoinPackage
from app.models.user import CoinAccount
from app.services import coins as coins_service
from app.services import freedompay
from tests.conftest import auth, login, make_user

SECRET = "fixture-secret"


def test_signature_matches_the_freedompay_documentation():
    params = {
        "pg_amount": "100", "pg_currency": "KZT", "pg_description": "Order #1001",
        "pg_merchant_id": "12345", "pg_order_id": "order_1001", "pg_salt": "a1b2c3d4",
    }
    assert freedompay.signature("init_payment.php", params, "test_secret_key") == (
        "b9ad75871668ca040f80f5f6b530e6ed"
    )
    # pg_sig itself never takes part in the signature.
    assert freedompay.signature("init_payment.php", {**params, "pg_sig": "x"}, "test_secret_key") \
        == "b9ad75871668ca040f80f5f6b530e6ed"


class FakeFreedomPay:
    """Отвечает на init_payment.php и get_status3.php; проверяет подпись запросов Puls."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, str]]] = []
        self.status: dict[str, str] = {"pg_payment_status": "waiting"}

    def handle(self, request: httpx.Request) -> httpx.Response:
        script = request.url.path.rsplit("/", 1)[-1]
        params = dict(parse_qsl(request.content.decode()))
        assert params["pg_sig"] == freedompay.signature(script, params, SECRET)
        self.calls.append((script, params))
        if script == freedompay.INIT_SCRIPT:
            body = {
                "pg_status": "ok", "pg_payment_id": "777",
                "pg_redirect_url": f"https://pay.test/{params['pg_order_id']}",
                "pg_redirect_url_type": "need data",
            }
        else:
            body = {"pg_status": "ok", "pg_payment_id": "777", **self.status}
        body["pg_salt"] = "reply-salt"
        body["pg_sig"] = freedompay.signature(script, body, SECRET)
        xml = "".join(f"<{key}>{value}</{key}>" for key, value in body.items())
        return httpx.Response(200, text=f'<?xml version="1.0"?><response>{xml}</response>')


@pytest.fixture
def gateway(monkeypatch) -> FakeFreedomPay:
    fake = FakeFreedomPay()
    monkeypatch.setattr(settings, "PAYMENTS_PROVIDER", "freedompay")
    monkeypatch.setattr(settings, "FREEDOMPAY_MERCHANT_ID", "12345")
    monkeypatch.setattr(settings, "FREEDOMPAY_SECRET_KEY", SecretStr(SECRET))
    monkeypatch.setattr(settings, "FREEDOMPAY_TESTING_MODE", False)
    monkeypatch.setattr(settings, "PUBLIC_API_URL", "https://puls.test")
    monkeypatch.setattr(settings, "PUBLIC_WEB_URL", "https://puls.test")
    transport = httpx.MockTransport(fake.handle)
    monkeypatch.setattr(freedompay, "httpx", types.SimpleNamespace(
        AsyncClient=lambda **kw: httpx.AsyncClient(transport=transport, **kw),
        HTTPError=httpx.HTTPError,
    ))
    return fake


def callback(order_id: str, **overrides: str) -> dict[str, str]:
    params = {
        "pg_order_id": order_id, "pg_payment_id": "777", "pg_amount": "2500",
        "pg_currency": "KZT", "pg_result": "1", "pg_can_reject": "1", "pg_testing_mode": "0",
        "pg_payment_date": "2026-12-03 12:00:00", "pg_salt": "callback-salt", **overrides,
    }
    params["pg_sig"] = freedompay.signature("result", params, SECRET)
    return params


RESULT = "/api/v1/payments/freedompay/result"


async def package_id(session, code: str = "coins_550") -> int:
    return await session.scalar(select(CoinPackage.id).where(CoinPackage.code == code))


async def start(client, session, user, code: str = "coins_550") -> dict:
    me = auth(await login(client, user.login))
    response = await client.post(
        "/api/v1/shop/coins/orders",
        json={"package_id": await package_id(session, code)},
        headers=me,
    )
    assert response.status_code == 201, response.text
    return response.json()


async def account(user_id: int) -> CoinAccount:
    """The account as it is in the database now, read apart from the test's own session."""
    async with SessionLocal() as db:
        return await db.scalar(select(CoinAccount).where(CoinAccount.user_id == user_id))


async def balance(_session, user_id: int) -> int:
    return (await account(user_id)).balance


async def test_an_empty_provider_switches_the_purchase_off(client, session, operator, monkeypatch):
    monkeypatch.setattr(settings, "PAYMENTS_PROVIDER", "")
    me = auth(await login(client, operator.login))
    shop = (await client.get("/api/v1/shop/coins", headers=me)).json()
    assert shop["enabled"] is False and shop["can_buy"] is True
    assert [p["coins"] for p in shop["packages"]] == [100, 550, 1200]
    response = await client.post(
        "/api/v1/shop/coins/orders", json={"package_id": await package_id(session)}, headers=me
    )
    assert response.status_code == 409 and response.json()["code"] == "payments_disabled"


async def test_an_operator_buys_coins_once_and_they_are_not_earnings(
    client, session, operator, head, gateway
):
    me = auth(await login(client, operator.login))
    shop = (await client.get("/api/v1/shop/coins", headers=me)).json()
    assert shop["enabled"] is True and shop["testing"] is False

    order = await start(client, session, operator)
    assert order["status"] == "pending" and order["coins"] == 550 and order["amount_tenge"] == 2500
    assert order["redirect_url"] == f"https://pay.test/{order['public_id']}"
    script, sent = gateway.calls[0]
    assert script == "init_payment.php"
    assert sent["pg_amount"] == "2500" and sent["pg_currency"] == "KZT"
    assert sent["pg_order_id"] == order["public_id"] and sent["pg_testing_mode"] == "0"
    assert sent["pg_result_url"] == "https://puls.test/api/v1/payments/freedompay/result"
    assert sent["pg_success_url"] == f"https://puls.test/shop/coins?order={order['public_id']}"
    assert await balance(session, operator.id) == 0  # nothing before the payment is confirmed

    for _ in range(2):  # Freedom Pay repeats the notification: the coins arrive once
        reply = await client.post(RESULT, data=callback(order["public_id"]))
        assert reply.status_code == 200 and "<pg_status>ok</pg_status>" in reply.text
    assert await balance(session, operator.id) == 550
    bought = await session.scalar(select(func.count(CoinTransaction.id)).where(
        CoinTransaction.tx_type == TxType.COIN_PURCHASE))
    assert bought == 1

    state = (await client.get(f"/api/v1/shop/coins/orders/{order['public_id']}", headers=me)).json()
    assert state["status"] == "paid" and state["redirect_url"] is None

    # Bought coins are spendable but are not earnings: no level, achievement or income.
    async with SessionLocal() as db:
        assert await coins_service.earned_total(db, operator.id) == 0
    assert (await account(operator.id)).total_earned == 0
    wallet = (await client.get("/api/v1/me/wallet", headers=me)).json()["summary"]
    assert (wallet["bought"], wallet["awarded"], wallet["balance"]) == (550, 0, 550)
    report = (await client.get(
        "/api/v1/admin/economy/report", headers=auth(await login(client, head.login))
    )).json()
    assert report["issued"]["bought"] == 550 and report["coins_sold_tenge"] == 2500
    assert report["average_income"] == 0 and report["earners"] == 0


async def test_a_forged_notification_is_refused(client, session, operator, gateway):
    order = await start(client, session, operator)
    forged = {**callback(order["public_id"]), "pg_amount": "1"}  # signature no longer matches
    reply = await client.post(RESULT, data=forged)
    assert reply.status_code == 400
    assert await balance(session, operator.id) == 0


async def test_a_wrong_amount_or_a_test_card_is_rejected_and_refunded(
    client, session, operator, gateway
):
    order = await start(client, session, operator)
    reply = await client.post(RESULT, data=callback(order["public_id"], pg_amount="500"))
    assert "<pg_status>rejected</pg_status>" in reply.text
    second = await start(client, session, operator)
    reply = await client.post(RESULT, data=callback(second["public_id"], pg_testing_mode="1"))
    assert "<pg_status>rejected</pg_status>" in reply.text
    assert await balance(session, operator.id) == 0
    statuses = set(await session.scalars(select(CoinOrder.status)))
    assert statuses == {"failed"}


async def test_a_declined_card_fails_the_order_without_coins(client, session, operator, gateway):
    order = await start(client, session, operator)
    reply = await client.post(RESULT, data=callback(
        order["public_id"], pg_result="0", pg_failure_description="Недостаточно средств"))
    assert "<pg_status>ok</pg_status>" in reply.text
    me = auth(await login(client, operator.login))
    state = (await client.get(f"/api/v1/shop/coins/orders/{order['public_id']}", headers=me)).json()
    assert state["status"] == "failed" and state["failure_reason"] == "Недостаточно средств"
    assert await balance(session, operator.id) == 0


async def test_the_status_check_credits_when_the_notification_is_late(
    client, session, operator, gateway
):
    order = await start(client, session, operator)
    gateway.status = {
        "pg_payment_status": "success", "pg_amount": "2500", "pg_currency": "KZT",
        "pg_testing_mode": "0",
    }
    me = auth(await login(client, operator.login))
    state = (await client.get(f"/api/v1/shop/coins/orders/{order['public_id']}", headers=me)).json()
    assert state["status"] == "paid"
    assert gateway.calls[-1][0] == "get_status3.php"
    # The notification arrives afterwards and changes nothing.
    reply = await client.post(RESULT, data=callback(order["public_id"]))
    assert "<pg_status>ok</pg_status>" in reply.text
    assert await balance(session, operator.id) == 550


async def test_only_operators_buy_and_only_their_own_orders(
    client, session, operator, head, gateway
):
    boss = auth(await login(client, head.login))
    response = await client.post(
        "/api/v1/shop/coins/orders", json={"package_id": await package_id(session)}, headers=boss
    )
    assert response.status_code == 403
    order = await start(client, session, operator)
    other = await make_user(session, login="op2")
    theirs = auth(await login(client, other.login))
    assert (await client.get(
        f"/api/v1/shop/coins/orders/{order['public_id']}", headers=theirs)).status_code == 404


async def test_heads_price_the_packages_and_see_the_payments(
    client, session, operator, supervisor, head, gateway
):
    boss = auth(await login(client, head.login))
    created = await client.post("/api/v1/admin/shop/coin-packages", headers=boss, json={
        "code": "coins_3000", "title": "Опт", "coins": 3000, "price_tenge": 11000})
    assert created.status_code == 201, created.text
    changed = await client.patch(
        f"/api/v1/admin/shop/coin-packages/{created.json()['id']}", headers=boss,
        json={"price_tenge": 10000, "is_active": False})
    assert changed.json()["price_tenge"] == 10000 and changed.json()["is_active"] is False
    me = auth(await login(client, operator.login))
    shop = (await client.get("/api/v1/shop/coins", headers=me)).json()
    assert "coins_3000" not in [p["code"] for p in shop["packages"]]  # switched off

    sv = auth(await login(client, supervisor.login))
    assert (await client.post("/api/v1/admin/shop/coin-packages", headers=sv, json={
        "code": "x_1", "title": "X", "coins": 1, "price_tenge": 1})).status_code == 403
    await start(client, session, operator)
    pending = "/api/v1/admin/shop/coin-orders?status=pending"
    orders = (await client.get(pending, headers=boss)).json()
    assert orders["total"] == 1 and orders["items"][0]["full_name"] == operator.full_name
    assert (await client.get("/api/v1/admin/shop/coin-orders", headers=sv)).status_code == 403


async def test_the_demo_checkout_works_without_a_merchant(client, session, operator, head):
    """The default: no contract and no keys; coins arrive without money, marked as a test."""
    assert settings.PAYMENTS_PROVIDER == "demo"
    me = auth(await login(client, operator.login))
    shop = (await client.get("/api/v1/shop/coins", headers=me)).json()
    assert shop["enabled"] is True and shop["testing"] is True

    # The operator comes from the site; the payment page lives on the API.
    response = await client.post(
        "/api/v1/shop/coins/orders",
        json={"package_id": await package_id(session, "coins_550")},
        headers={**me, "Origin": "https://web.puls.test"},
    )
    assert response.status_code == 201, response.text
    order = response.json()
    page_url = order["redirect_url"]
    assert page_url.startswith("http://test/api/v1/payments/demo/") and "key=" in page_url
    page = await client.get(page_url)
    assert page.status_code == 200
    assert "ДЕМО" in page.text and "Оплатить 2\u00a0500 ₸" in page.text
    assert 'name="card' not in page.text  # the demo card is shown, never sent
    assert (await client.get(page_url.split("?")[0] + "?key=wrong")).status_code == 404

    key = page_url.split("key=")[1]
    paid = await client.post(page_url.split("?")[0], data={"key": key, "result": "paid"})
    assert paid.status_code == 303
    assert paid.headers["location"] == f"https://web.puls.test/shop/coins?order={order['public_id']}"
    assert await balance(session, operator.id) == 550
    again = await client.post(page_url.split("?")[0], data={"key": key, "result": "paid"})
    assert again.status_code == 303 and await balance(session, operator.id) == 550

    # Demo money is not money: the month report sells nothing.
    report = (await client.get(
        "/api/v1/admin/economy/report", headers=auth(await login(client, head.login))
    )).json()
    assert report["issued"]["bought"] == 550 and report["coins_sold_tenge"] == 0


async def test_the_demo_card_can_be_declined_or_cancelled(client, session, operator):
    for choice, reason in (
        ({"result": "declined"}, "Банк отклонил платёж (демо)"),
        ({"result": "paid", "action": "cancel"}, "Оплата отменена"),
    ):
        order = await start(client, session, operator, "coins_100")
        url, key = order["redirect_url"].split("?key=")
        assert (await client.post(url, data={"key": key, **choice})).status_code == 303
        me = auth(await login(client, operator.login))
        state = (await client.get(
            f"/api/v1/shop/coins/orders/{order['public_id']}", headers=me)).json()
        assert (state["status"], state["failure_reason"]) == ("failed", reason)
    assert await balance(session, operator.id) == 0


async def test_operators_role_is_required_even_with_a_section_grant(client, session, gateway):
    trainer = await make_user(session, login="tr1", role=Role.TRAINER)
    token = auth(await login(client, trainer.login))
    response = await client.post(
        "/api/v1/shop/coins/orders", json={"package_id": await package_id(session)}, headers=token
    )
    assert response.status_code == 403
