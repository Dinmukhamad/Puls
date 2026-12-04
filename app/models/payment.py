"""Покупка коинов за деньги: пакеты и заказы (docs/COIN_PURCHASE.md)."""
from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.db.base import Base, TimestampMixin

JSONType = JSON().with_variant(JSONB(), "postgresql")


class CoinOrderStatus(StrEnum):
    PENDING = "pending"  # заказ создан, оператор на странице оплаты
    PAID = "paid"  # платёж подтверждён, коины зачислены
    FAILED = "failed"  # платёж отклонён, отменён или время на оплату вышло


class CoinPackage(Base, TimestampMixin):
    """Пакет коинов в продаже. Цены и скидки за объём меняет руководитель."""

    __tablename__ = "coin_packages"
    __table_args__ = (
        CheckConstraint("coins > 0", name="coins_positive"),
        CheckConstraint("price_tenge > 0", name="price_positive"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    title: Mapped[str] = mapped_column(String(120))
    coins: Mapped[int] = mapped_column(Integer, nullable=False)
    price_tenge: Mapped[int] = mapped_column(Integer, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=100)


class CoinOrder(Base, TimestampMixin):
    """
    Заказ оператора на покупку коинов.

    Коины и цена копируются из пакета в момент заказа: изменение пакета не меняет уже
    оплаченные и ожидающие заказы. Зачисление идёт одной операцией журнала с ключом
    ``coin_order:{id}``, поэтому повторное уведомление платёжной системы ничего не удваивает.
    """

    __tablename__ = "coin_orders"
    __table_args__ = (
        CheckConstraint("coins > 0", name="coins_positive"),
        CheckConstraint("amount_tenge > 0", name="amount_positive"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    #: Номер заказа для платёжной системы и адреса возврата: случайный, его нельзя угадать.
    public_id: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    #: Деньги - записи не удаляются вместе с пользователем (пользователей и так не удаляют).
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), index=True, nullable=False
    )
    package_id: Mapped[int | None] = mapped_column(
        ForeignKey("coin_packages.id", ondelete="SET NULL"), nullable=True
    )
    coins: Mapped[int] = mapped_column(Integer, nullable=False)
    amount_tenge: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(String(16), default=CoinOrderStatus.PENDING, index=True)
    provider: Mapped[str] = mapped_column(String(16), nullable=False)
    #: Тестовый платёж (тестовые карты Freedom Pay или учебная страница): деньги не списаны.
    testing: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    provider_payment_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    redirect_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: Когда последний раз спрашивали статус у платёжной системы (не чаще раза в 10 секунд).
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    failure_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    transaction_id: Mapped[int | None] = mapped_column(
        ForeignKey("coin_transactions.id", ondelete="SET NULL"), nullable=True
    )
    #: Что сообщила платёжная система (без данных карты).
    meta: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
