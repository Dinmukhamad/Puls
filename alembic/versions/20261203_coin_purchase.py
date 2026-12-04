"""Coins bought for money (docs/COIN_PURCHASE.md): packages on sale and operators' orders paid
through Freedom Pay. The packages themselves are seeded by app/db/init_db.py."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20261203_coin_purchase"
down_revision = "20261020_report_facts"
branch_labels = depends_on = None

JSON_TYPE = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _stamps():
    return [
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
    ]


def upgrade():
    op.create_table(
        "coin_packages",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("code", sa.String(64), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("coins", sa.Integer(), nullable=False),
        sa.Column("price_tenge", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="100"),
        *_stamps(),
        sa.CheckConstraint("coins > 0", name="ck_coin_packages_coins_positive"),
        sa.CheckConstraint("price_tenge > 0", name="ck_coin_packages_price_positive"),
    )
    op.create_index("ix_coin_packages_code", "coin_packages", ["code"], unique=True)
    op.create_index("ix_coin_packages_is_active", "coin_packages", ["is_active"])
    op.create_index("ix_coin_packages_created_at", "coin_packages", ["created_at"])

    op.create_table(
        "coin_orders",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("public_id", sa.String(32), nullable=False),
        sa.Column(
            "user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column(
            "package_id",
            sa.Integer(),
            sa.ForeignKey("coin_packages.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("coins", sa.Integer(), nullable=False),
        sa.Column("amount_tenge", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("provider", sa.String(16), nullable=False),
        sa.Column("testing", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("provider_payment_id", sa.String(64), nullable=True),
        sa.Column("redirect_url", sa.Text(), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("failure_reason", sa.Text(), nullable=True),
        sa.Column(
            "transaction_id",
            sa.Integer(),
            sa.ForeignKey("coin_transactions.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("meta", JSON_TYPE, nullable=True),
        *_stamps(),
        sa.CheckConstraint("coins > 0", name="ck_coin_orders_coins_positive"),
        sa.CheckConstraint("amount_tenge > 0", name="ck_coin_orders_amount_positive"),
    )
    op.create_index("ix_coin_orders_public_id", "coin_orders", ["public_id"], unique=True)
    op.create_index("ix_coin_orders_user_id", "coin_orders", ["user_id"])
    op.create_index("ix_coin_orders_status", "coin_orders", ["status"])
    op.create_index("ix_coin_orders_provider_payment_id", "coin_orders", ["provider_payment_id"])
    op.create_index("ix_coin_orders_created_at", "coin_orders", ["created_at"])


def downgrade():
    for name in (
        "ix_coin_orders_created_at",
        "ix_coin_orders_provider_payment_id",
        "ix_coin_orders_status",
        "ix_coin_orders_user_id",
        "ix_coin_orders_public_id",
    ):
        op.drop_index(name, table_name="coin_orders")
    op.drop_table("coin_orders")
    for name in ("ix_coin_packages_created_at", "ix_coin_packages_is_active", "ix_coin_packages_code"):
        op.drop_index(name, table_name="coin_packages")
    op.drop_table("coin_packages")
