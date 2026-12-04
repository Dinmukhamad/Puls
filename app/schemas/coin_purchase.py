"""Схемы покупки коинов за деньги (docs/COIN_PURCHASE.md)."""
from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class CoinPackageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    title: str
    coins: int
    price_tenge: int
    is_active: bool
    sort_order: int


class CoinPackageCreate(BaseModel):
    code: str = Field(min_length=2, max_length=64, pattern=r"^[a-z0-9_]+$")
    title: str = Field(min_length=1, max_length=120)
    coins: int = Field(gt=0, le=1_000_000)
    price_tenge: int = Field(gt=0, le=10_000_000)
    is_active: bool = True
    sort_order: int = Field(default=100, ge=0, le=10_000)


class CoinPackageUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=120)
    coins: int | None = Field(default=None, gt=0, le=1_000_000)
    price_tenge: int | None = Field(default=None, gt=0, le=10_000_000)
    is_active: bool | None = None
    sort_order: int | None = Field(default=None, ge=0, le=10_000)


class CoinOrderCreate(BaseModel):
    package_id: int


class CoinOrderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    public_id: str
    coins: int
    amount_tenge: int
    status: str
    testing: bool
    failure_reason: str | None
    created_at: datetime
    paid_at: datetime | None
    #: Страница оплаты: только у ожидающего заказа, чтобы вернуться к начатой оплате.
    redirect_url: str | None = None


class CoinShopOut(BaseModel):
    #: Покупка подключена на сервере.
    enabled: bool
    #: "demo" - демо-оплата без денег, "freedompay" - настоящая оплата, None - выключено.
    provider: str | None = None
    #: Платежи тестовые: деньги не списываются.
    testing: bool
    #: Покупать могут только операторы.
    can_buy: bool
    #: Базовый курс экономики, от него считается выгода пакета.
    coin_rate_tenge: float
    packages: list[CoinPackageOut]
    orders: list[CoinOrderOut]


class CoinOrderAdminOut(CoinOrderOut):
    id: int
    user_id: int
    full_name: str
    provider: str
    provider_payment_id: str | None
