"""
Freedom Pay (бывший Paybox), Казахстан: оплата картой на защищённой странице платёжной системы.

Данные карты вводятся только на странице Freedom Pay и в Puls не попадают. Puls создаёт платёж
(``init_payment.php``), отправляет оператора по ``pg_redirect_url`` и узнаёт результат из
уведомления на ``pg_result_url`` или запросом статуса (``get_status3.php``).

Подпись ``pg_sig`` (https://docs.freedompay.kz/overview-741636m0.md): MD5 от строки
«имя скрипта;значения всех параметров, кроме pg_sig, по алфавиту имён;секретный ключ».
Имя скрипта - последний сегмент адреса: ``init_payment.php``, ``get_status3.php``, а для
уведомления - последний сегмент нашего ``pg_result_url`` (``result``).
"""
from __future__ import annotations

import hashlib
import secrets
import xml.etree.ElementTree as ET
from collections.abc import Mapping
from dataclasses import dataclass
from xml.sax.saxutils import escape

import httpx

from app.core.config import settings

INIT_SCRIPT = "init_payment.php"
STATUS_SCRIPT = "get_status3.php"
#: Последний сегмент адреса уведомлений (api/v1/payments.py): им подписывается уведомление.
RESULT_SCRIPT = "result"
#: Сколько секунд у оператора на оплату (минимум у Freedom Pay - 60).
LIFETIME_SECONDS = 1800
TIMEOUT = httpx.Timeout(15.0, connect=5.0)


class FreedomPayError(Exception):
    """Платёжная система недоступна, ответила ошибкой или неверной подписью."""


def signature(script: str, params: Mapping[str, object], secret: str) -> str:
    """``pg_sig`` для набора параметров. Вложенных массивов Puls не передаёт."""
    values = [str(params[key]) for key in sorted(params) if key != "pg_sig"]
    return hashlib.md5(";".join([script, *values, secret]).encode("utf-8")).hexdigest()


def _secret() -> str:
    return settings.FREEDOMPAY_SECRET_KEY.get_secret_value()


def configured() -> bool:
    return bool(settings.FREEDOMPAY_MERCHANT_ID and _secret() and settings.PUBLIC_API_URL)


def verify(script: str, params: Mapping[str, str]) -> bool:
    expected = signature(script, params, _secret())
    return secrets.compare_digest(expected, str(params.get("pg_sig", "")))


def signed(script: str, params: dict[str, str]) -> dict[str, str]:
    params = {**params, "pg_salt": secrets.token_hex(8)}
    params["pg_sig"] = signature(script, params, _secret())
    return params


def parse(xml: str) -> dict[str, str]:
    """Плоский ответ ``<response>…</response>`` в словарь (вложенные элементы не нужны)."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        raise FreedomPayError("Платёжная система прислала непонятный ответ") from exc
    return {child.tag: (child.text or "").strip() for child in root if len(child) == 0}


def reply(status: str, description: str = "") -> str:
    """Ответ на уведомление: ``ok`` - принято, ``rejected`` - вернуть деньги покупателю."""
    body = {"pg_status": status, "pg_description": description, "pg_salt": secrets.token_hex(8)}
    body["pg_sig"] = signature(RESULT_SCRIPT, body, _secret())
    inner = "".join(f"<{key}>{escape(value)}</{key}>" for key, value in body.items())
    return f'<?xml version="1.0" encoding="utf-8"?><response>{inner}</response>'


async def _call(script: str, params: dict[str, str]) -> dict[str, str]:
    url = f"{settings.FREEDOMPAY_API_URL.rstrip('/')}/{script}"
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            response = await client.post(url, data=signed(script, params))
    except httpx.HTTPError as exc:
        raise FreedomPayError("Платёжная система не отвечает. Попробуйте ещё раз.") from exc
    if response.status_code != 200:
        raise FreedomPayError(f"Платёжная система ответила кодом {response.status_code}")
    data = parse(response.text)
    if data.get("pg_status") != "ok":
        code = data.get("pg_error_code") or "?"
        text = data.get("pg_error_description") or "без описания"
        raise FreedomPayError(f"Платёжная система отказала: {text} (код {code})")
    # Ответы с pg_status=ok подписаны; ошибки - нет.
    if "pg_sig" in data and not verify(script, data):
        raise FreedomPayError("Подпись ответа платёжной системы не сошлась")
    return data


@dataclass(slots=True)
class Started:
    payment_id: str
    redirect_url: str


async def init_payment(
    *,
    order_id: str,
    amount_tenge: int,
    description: str,
    user_id: int,
    email: str | None,
    phone: str | None,
    return_url: str,
) -> Started:
    params = {
        "pg_merchant_id": settings.FREEDOMPAY_MERCHANT_ID,
        "pg_order_id": order_id,
        "pg_amount": str(amount_tenge),
        "pg_currency": "KZT",
        "pg_description": description,
        "pg_result_url": result_url(),
        "pg_request_method": "POST",
        "pg_success_url": return_url,
        "pg_failure_url": return_url,
        "pg_success_url_method": "GET",
        "pg_failure_url_method": "GET",
        "pg_lifetime": str(LIFETIME_SECONDS),
        "pg_language": "ru",
        "pg_user_id": str(user_id),
        "pg_testing_mode": "1" if settings.FREEDOMPAY_TESTING_MODE else "0",
    }
    if email:
        params["pg_user_contact_email"] = email
    digits = "".join(ch for ch in phone or "" if ch.isdigit())
    if len(digits) >= 10:
        params["pg_user_phone"] = digits
    data = await _call(INIT_SCRIPT, params)
    if not data.get("pg_redirect_url") or not data.get("pg_payment_id"):
        raise FreedomPayError("Платёжная система не вернула страницу оплаты")
    return Started(payment_id=data["pg_payment_id"], redirect_url=data["pg_redirect_url"])


async def status(order_id: str) -> dict[str, str]:
    """Состояние платежа по номеру заказа.

    ``pg_payment_status``: new, waiting, process, success или error.
    """
    return await _call(
        STATUS_SCRIPT,
        {"pg_merchant_id": settings.FREEDOMPAY_MERCHANT_ID, "pg_order_id": order_id},
    )


def result_url() -> str:
    base = settings.PUBLIC_API_URL.rstrip("/")
    return f"{base}{settings.API_V1_PREFIX}/payments/freedompay/{RESULT_SCRIPT}"
