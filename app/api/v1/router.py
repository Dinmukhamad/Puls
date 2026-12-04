"""Сборка всех маршрутов версии v1."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import (
    access,
    admin_config,
    admin_days,
    admin_panel,
    admin_users,
    admin_weeks,
    analytics,
    auth,
    cabinet,
    city,
    city_estate,
    city_sandbox,
    city_seasons,
    crm,
    crm_course,
    crm_draft,
    crm_training,
    dispatch,
    driver,
    economy,
    games,
    learning,
    oktell,
    payments,
    progress,
    rating,
    scenarios,
    shop,
    supervisor_teams,
    system,
    telegram,
    telemetry,
    trainee,
    violations,
    voice_scenarios,
    voice_training,
    wallet,
    work_sites_access,
)

api_router = APIRouter()
api_router.include_router(trainee.router)
api_router.include_router(city.router)
api_router.include_router(city_estate.router)
api_router.include_router(city_sandbox.router)
api_router.include_router(city_seasons.router)
api_router.include_router(work_sites_access.router)
api_router.include_router(crm.router)
api_router.include_router(crm_course.router)
api_router.include_router(crm_draft.router)
api_router.include_router(crm_training.router)
api_router.include_router(dispatch.router)
api_router.include_router(oktell.router)
api_router.include_router(access.router)
api_router.include_router(auth.router)
api_router.include_router(telegram.router)
api_router.include_router(cabinet.router)
api_router.include_router(rating.router)
api_router.include_router(shop.router)
api_router.include_router(payments.router)
api_router.include_router(admin_panel.router)
api_router.include_router(admin_weeks.router)
api_router.include_router(economy.router)
api_router.include_router(admin_days.router)
api_router.include_router(violations.router)
api_router.include_router(admin_config.router)
api_router.include_router(admin_users.router)
api_router.include_router(supervisor_teams.router)
api_router.include_router(system.router)
api_router.include_router(progress.router)
api_router.include_router(analytics.router)
api_router.include_router(driver.router)
api_router.include_router(voice_training.router)
api_router.include_router(voice_scenarios.router)
api_router.include_router(learning.router)
api_router.include_router(scenarios.router)
api_router.include_router(games.router)
api_router.include_router(wallet.router)
api_router.include_router(telemetry.router)
