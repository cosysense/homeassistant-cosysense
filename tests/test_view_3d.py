"""The 3D view's routes: current drawing each time, no token in the browser, nothing for strangers."""
from __future__ import annotations

import pytest
from custom_components.cosysense.const import DOMAIN
from custom_components.cosysense.view_3d import CARD_URL, THREE_FILE
from homeassistant.core import HomeAssistant

from .conftest import COGNITO, DEFAULT_BASE_URL, ID_TOKEN, OTHER_SITE, SITE, load

NOW = "2026-11-03T08:12:00+00:00"
BUILDING = "00000000-0000-4000-8000-000000000010"
ROOM = "00000000-0000-4000-8000-000000000500"
SHAPE_URL = f"{DEFAULT_BASE_URL}/api/v1/sites/{SITE}/buildings/{BUILDING}/shape"
GLB_URL = f"{SHAPE_URL}.glb"
HERE = f"/api/cosysense/sites/{SITE}/buildings/{BUILDING}"


@pytest.fixture
async def ready(hass: HomeAssistant, mock_api, entry, freezer):
    freezer.move_to(NOW)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return mock_api


async def test_a_changed_drawing_is_served_on_the_next_load_and_an_unchanged_one_is_304(ready, hass_client) -> None:
    client = await hass_client()
    ready.get(GLB_URL, content=b"glTF one", headers={"ETag": '"one"', "Content-Type": "model/gltf-binary"})
    first = await client.get(f"{HERE}/shape.glb")
    assert (first.status, first.content_type, first.headers["ETag"]) == (200, "model/gltf-binary", '"one"')
    assert first.headers["Cache-Control"] == "private, no-cache"
    assert ID_TOKEN not in str(first.headers)

    ready.clear_requests()
    ready.get(GLB_URL, status=304, headers={"ETag": '"one"', "Content-Type": "model/gltf-binary"})
    held = await client.get(f"{HERE}/shape.glb", headers={"If-None-Match": '"one"'})
    assert (held.status, ready.mock_calls[-1][3]["If-None-Match"]) == (304, '"one"')

    ready.clear_requests()
    ready.get(GLB_URL, content=b"glTF two", headers={"ETag": '"two"', "Content-Type": "model/gltf-binary"})
    changed = await client.get(f"{HERE}/shape.glb", headers={"If-None-Match": '"one"'})
    assert (changed.status, await changed.read()) == (200, b"glTF two")


async def test_the_plan_passes_through_unchanged(ready, hass_client) -> None:
    ready.get(SHAPE_URL, json=load("shape"), headers={"ETag": '"s"', "Content-Type": "application/json"})
    assert await (await (await hass_client()).get(f"{HERE}/shape")).json() == load("shape")


@pytest.mark.parametrize("upstream, shown", [(404, 404), (403, 404), (500, 502)])
async def test_a_building_without_a_drawing_is_told_from_a_fault(ready, hass_client, upstream, shown) -> None:
    ready.get(GLB_URL, status=upstream)
    assert (await (await hass_client()).get(f"{HERE}/shape.glb")).status == shown


async def test_an_ended_session_is_renewed_once(ready, hass_client) -> None:
    ready.get(GLB_URL, status=401)
    before = sum(str(call[1]) == COGNITO for call in ready.mock_calls)
    assert (await (await hass_client()).get(f"{HERE}/shape.glb")).status == 502
    assert sum(str(call[1]) == COGNITO for call in ready.mock_calls) == before + 1


async def test_strangers_and_other_sites_get_nothing(ready, hass_client, hass_client_no_auth) -> None:
    ready.get(GLB_URL, content=b"glTF")
    stranger = await hass_client_no_auth()
    for path in ("shape", "shape.glb"):
        assert (await stranger.get(f"{HERE}/{path}")).status == 401
    assert (await (await hass_client()).get(f"/api/cosysense/sites/{OTHER_SITE}/buildings/{BUILDING}/shape.glb")).status == 404


async def test_the_card_learns_its_buildings_and_loads_from_home_assistant_alone(ready, hass_ws_client, hass_client_no_auth) -> None:
    socket = await hass_ws_client()
    await socket.send_json({"id": 1, "type": "cosysense/buildings"})
    assert (await socket.receive_json())["result"] == {
        "buildings": [{"site_uuid": SITE, "building_uuid": BUILDING, "name": "Main Building"}],
    }
    browser = await hass_client_no_auth()
    for file in (CARD_URL, f"/{DOMAIN}/{THREE_FILE}"):
        script = await browser.get(file)
        assert script.status == 200 and "https://portal" not in await script.text()


async def test_an_open_room_gets_its_readings_now_and_when_they_change(ready, hass, entry, hass_ws_client) -> None:
    socket = await hass_ws_client()
    await socket.send_json({"id": 1, "type": "cosysense/live", "site_uuid": SITE, "element": ROOM})
    assert (await socket.receive_json())["success"]
    live = (await socket.receive_json())["event"]
    co2 = next(point for point in live["points"] if point["entity_class"] == "CO2_Sensor")
    assert (live["degraded"], co2["value"], co2["unit"]) == (False, 942.0, "ppm")

    coordinator = entry.runtime_data
    coordinator.data.readings["00000000-0000-4000-8000-000000000101"]["value"] = 700.0
    coordinator.async_update_listeners()
    live = (await socket.receive_json())["event"]
    assert next(p["value"] for p in live["points"] if p["entity_class"] == "CO2_Sensor") == 700.0

    coordinator.data.readings["00000000-0000-4000-8000-000000000101"]["updated_at"] = "2026-11-02T00:00:00+00:00"
    coordinator.async_update_listeners()
    assert all(p["entity_class"] != "CO2_Sensor" for p in (await socket.receive_json())["event"]["points"])
