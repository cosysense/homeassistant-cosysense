"""The 3D view: the card, and the building it draws, read from Cosysense through this Home Assistant.

The browser never gets the Cosysense token. Nothing is stored here: every read asks Cosysense
for the current version, and the browser's own cache answers when it has not changed (304).
"""
from __future__ import annotations

from http import HTTPStatus
from pathlib import Path
from typing import Any

import voluptuous as vol
from aiohttp import web
from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView, StaticPathConfig
from homeassistant.core import HomeAssistant, callback
from homeassistant.loader import async_get_integration

from .api import Answer, CosysenseError
from .const import DOMAIN
from .coordinator import CosysenseCoordinator
from .entity import is_current
from .sensor import describe

CARD_FILE = "cosysense-3d-card.js"
CARD_URL = f"/{DOMAIN}/{CARD_FILE}"
THREE_FILE = "cosysense-three.js"
_UUID = "[0-9a-fA-F-]{36}"
_BUILDING = f"/api/{DOMAIN}/sites/{{site_uuid:{_UUID}}}/buildings/{{building_uuid:{_UUID}}}"

async def async_setup_3d(hass: HomeAssistant) -> None:
    hass.http.register_view(DrawingView)
    websocket_api.async_register_command(hass, ws_buildings)
    websocket_api.async_register_command(hass, ws_live)
    await hass.http.async_register_static_paths(
        [StaticPathConfig(f"/{DOMAIN}/{file}", str(Path(__file__).parent / "frontend" / file), True) for file in (CARD_FILE, THREE_FILE)]
    )
    if "frontend" in hass.config.components:
        from homeassistant.components.frontend import add_extra_js_url

        version = (await async_get_integration(hass, DOMAIN)).version
        add_extra_js_url(hass, f"{CARD_URL}?v={version}")


def _coordinators(hass: HomeAssistant) -> list[CosysenseCoordinator]:
    return [entry.runtime_data for entry in hass.config_entries.async_loaded_entries(DOMAIN)]


def _coordinator(hass: HomeAssistant, site_uuid: str) -> CosysenseCoordinator | None:
    return next((c for c in _coordinators(hass) if c.site_uuid == site_uuid), None)


def _failed(answer: Answer | None) -> web.Response:
    """404 where there is nothing to show, 502 for anything else that went wrong at Cosysense."""
    missing = answer is None or answer.status in (HTTPStatus.FORBIDDEN, HTTPStatus.NOT_FOUND)
    return web.Response(status=HTTPStatus.NOT_FOUND if missing else HTTPStatus.BAD_GATEWAY)


class DrawingView(HomeAssistantView):
    """A building as shape (the plan, GeoJSON) and shape.glb (in 3D, glTF)."""

    url = _BUILDING + "/{drawing:shape|shape\\.glb}"
    name = f"api:{DOMAIN}:drawing"

    async def get(self, request: web.Request, site_uuid: str, building_uuid: str, drawing: str) -> web.Response:
        coordinator = _coordinator(request.app["hass"], site_uuid)
        if coordinator is None:
            return _failed(None)
        etag = request.headers.get("If-None-Match")
        try:
            answer = await coordinator.api.drawing(f"/api/v1/sites/{site_uuid}/buildings/{building_uuid}/{drawing}", etag)
        except CosysenseError:
            return web.Response(status=HTTPStatus.BAD_GATEWAY)
        if answer.status not in (HTTPStatus.OK, HTTPStatus.NOT_MODIFIED):
            return _failed(answer)
        headers = {"Cache-Control": "private, no-cache", **({"ETag": answer.etag} if answer.etag else {})}
        if answer.status == HTTPStatus.NOT_MODIFIED:
            return web.Response(status=HTTPStatus.NOT_MODIFIED, headers=headers)
        response = web.Response(body=answer.body, content_type=answer.content_type, headers=headers)
        response.enable_compression()
        return response


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/buildings"})
@websocket_api.async_response
async def ws_buildings(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """The buildings the card can show."""
    buildings = []
    try:
        for coordinator in _coordinators(hass):
            buildings += [{"site_uuid": coordinator.site_uuid, **b} for b in await coordinator.api.buildings(coordinator.site_uuid)]
    except CosysenseError as err:
        connection.send_error(msg["id"], "unreachable", str(err))
        return
    connection.send_result(msg["id"], {"buildings": buildings})


def live_points(coordinator: CosysenseCoordinator, element: str) -> list[dict[str, Any]]:
    """What a room or an item reads now. A value Home Assistant shows as unavailable is left out."""
    points = []
    for equipment in coordinator.data.equipment:
        if element not in (equipment["equipment_uuid"], equipment.get("space_uuid")):
            continue
        for point in equipment.get("points", []):
            reading = coordinator.data.readings.get(point["point_uuid"])
            if not is_current(coordinator, reading) or not isinstance(reading["value"], (int, float)) or isinstance(reading["value"], bool):
                continue
            _, _, unit, scale, _ = describe(point, equipment)
            points.append({
                "entity_class": point["entity_class"], "name": point["name"], "unit": unit, "value": reading["value"] * scale,
            })
    return points


@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/live", vol.Required("site_uuid"): str, vol.Required("element"): str,
})
@callback
def ws_live(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """The readings of one room or item, now and again whenever they change."""
    coordinator = _coordinator(hass, msg["site_uuid"])
    if coordinator is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "This site is not set up")
        return

    @callback
    def send() -> None:
        connection.send_event(msg["id"], {
            "id": msg["element"], "points": live_points(coordinator, msg["element"]),
            "degraded": not coordinator.last_update_success,
        })

    connection.subscriptions[msg["id"]] = coordinator.async_add_listener(send)
    connection.send_result(msg["id"])
    send()
