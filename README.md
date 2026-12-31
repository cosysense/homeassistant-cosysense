# Cosysense for Home Assistant

**Your building as open data: every room, sensor and meter, live and in 3D.**

[![Validate](https://github.com/cosysense/homeassistant-cosysense/actions/workflows/validate.yml/badge.svg)](https://github.com/cosysense/homeassistant-cosysense/actions/workflows/validate.yml)
[![Release](https://img.shields.io/github/v/release/cosysense/homeassistant-cosysense)](https://github.com/cosysense/homeassistant-cosysense/releases)
[![HACS custom repository](https://img.shields.io/badge/HACS-custom-41BDF5)](https://hacs.xyz)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-green)](LICENSE)

![One floor of a demo building in Home Assistant, with the live readings of a meeting room](https://raw.githubusercontent.com/cosysense/homeassistant-cosysense/main/images/3d-room.png)

[Cosysense](https://cosysense.space) cuts energy use in commercial buildings. This integration brings your Cosysense sites into Home Assistant: CO2, occupancy, temperature, electricity, gas and water, and the building itself in 3D.

- **Placed by room.** Every sensor and meter becomes a device in the Home Assistant area named after its room.
- **Live.** Changed readings are pushed as they arrive.
- **In 3D.** A dashboard card draws the building. Click a room to see its readings now.
- **Energy dashboard.** Electricity, gas and water meters work with it.
- **Read-only.** The integration cannot change anything in your building.

## Built on open standards

Building data is usually locked in one vendor's names and formats. Here each part uses a published standard, so other software can read it without a translation for every site.

| What | Standard | What it gives you |
| --- | --- | --- |
| What a thing is | [Brick](https://brickschema.org) and [RealEstateCore](https://www.realestatecore.io) classes | `CO2_Sensor` means the same in every building, whoever made the sensor. Where neither has a class, such as a meter's own register, we add one in the same style |
| What a number means | [QUDT](https://qudt.org) units | A reading says its unit, so nobody guesses between Wh and kWh |
| The building in 3D | [glTF 2.0](https://www.khronos.org/gltf/) | Opens in three.js, Babylon.js, Blender and most 3D programs |
| The floor plans | [GeoJSON](https://geojson.org), with feature names from [IMDF](https://docs.ogc.org/cs/20-094/) | Any GeoJSON library can draw them |
| Live readings | [MQTT](https://mqtt.org) over TLS | Changes arrive without polling |
| The API | [OpenAPI](https://www.openapis.org) | The tests check this integration against the published description |

One ID ties them together: a room or a device has the same ID in the 3D file, the floor plan and the readings. The 3D card uses only that file and those readings, so you can [build your own](#build-your-own-card).

## What you need

- A Cosysense site with sensors.
- An integration token from Cosysense: an app client ID and a refresh token. Ask your Cosysense contact. The token is read-only, covers only the sites it was granted for and lasts 90 days.

## Install

1. In HACS, open the menu, choose **Custom repositories**, add `https://github.com/cosysense/homeassistant-cosysense` with category **Integration**, then install **Cosysense**.
2. Restart Home Assistant.
3. Go to **Settings > Devices & services > Add integration > Cosysense**. Enter the client ID and refresh token, then pick your sites. Each site becomes its own entry.

Manual install: copy `custom_components/cosysense` into your `config/custom_components` folder and restart.

## 3D view

The card shows your building in 3D. Click a room or a device to see its readings now.

1. Open a dashboard, choose **Edit > Add card** and search for **Cosysense 3D building**.
2. Save. With several buildings, type the name of the one you want under **Building**.

Or in YAML:

```yaml
type: custom:cosysense-3d-card
building: Main Building # optional: name or ID, your first building without it
title: Our office # optional
```

If the card is not in the list, reload the browser page once.

![The same demo building from outside](https://raw.githubusercontent.com/cosysense/homeassistant-cosysense/main/images/3d-building.png)

Choose a floor at the top to look inside, drag to turn, scroll or pinch to zoom.

- **Updates.** Cosysense keeps the only copy of the building. The card asks for the current version when it loads and every 5 minutes after that. A change shows by itself, with no new release or export, usually within 10 minutes. An unchanged building is not downloaded again.
- **No connection.** A drawing on screen stays. A card that loads meanwhile says that Cosysense cannot be reached and tries again every 30 seconds.
- **No outside or furniture.** The building has a floor plan in Cosysense but no 3D model yet, so the card draws plain floors, walls and rooms. Ask your Cosysense contact for a model.
- **Privacy.** The browser talks only to your Home Assistant, which reads Cosysense with your token.

### Build your own card

A building is two files in open formats, and the card above is just one reader of them. Both are read through your Home Assistant with the user's own sign-in:

| File | Format | Opens in |
| --- | --- | --- |
| `/api/cosysense/sites/{site}/buildings/{building}/shape` | GeoJSON, the 2D floor plans | any GeoJSON or SVG drawing library |
| `/api/cosysense/sites/{site}/buildings/{building}/shape.glb` | [glTF 2.0](https://www.khronos.org/gltf/) binary, the whole building in 3D | three.js, Babylon.js, Blender and most 3D programs |

```js
const { buildings } = await hass.callWS({ type: "cosysense/buildings" });
const { site_uuid, building_uuid } = buildings[0];
const answer = await hass.fetchWithAuth(`/api/cosysense/sites/${site_uuid}/buildings/${building_uuid}/shape`);
const plan = await answer.json();
```

```json
{
  "type": "FeatureCollection",
  "contract_version": "0.1",
  "building": { "id": "00000000-0000-4000-8000-000000000010", "name": "Main Building" },
  "coordinates": "Local metres, x to the right of the plan and y up the page. Not longitude and latitude.",
  "scale_estimated": false,
  "levels_not_shown": [],
  "features": [
    {
      "type": "Feature",
      "id": "00000000-0000-4000-8000-000000000500",
      "geometry": { "type": "Polygon", "coordinates": [[[0.3, 0.3], [5, 0.3], [5, 5.7], [0.3, 5.7], [0.3, 0.3]]] },
      "properties": {
        "feature_type": "unit",
        "name": "Meeting Room",
        "entity_class": "Room",
        "level_id": "00000000-0000-4000-8000-000000000020"
      }
    }
  ]
}
```

- **Coordinates are local metres**, not longitude and latitude, so a map tool will put the building in the wrong place. The glTF file is Y up: a plan point `(x, y)` is at `(x, height, -y)`.
- `feature_type` is `level`, `unit` (a room), `zone`, `opening` (a door) or `fixture` (anything built in or placed, told apart by `category`). The names follow [IMDF](https://docs.ogc.org/cs/20-094/) where it has one, but this is not an IMDF file. `entity_class` is a [Brick](https://brickschema.org) or REC class, or one of our additions to them.
- **Readings.** An equipment `id` is the Cosysense ID of its Home Assistant device: `hass.devices[...].identifiers` holds `["cosysense", id]`. For live readings of a room or equipment, subscribe with `hass.connection.subscribeMessage(callback, { type: "cosysense/live", site_uuid, element: id })`.
- **The glTF file is a tree.** The building holds a node per floor, and a floor holds a node per room, per piece of equipment and per kind of part. `extras` on each says what it is:

  | Node | `feature_type` | `category` | Also in `extras` |
  | --- | --- | --- | --- |
  | Building (the first node) | | | `contract_version`, `building`, `detail` |
  | Floor | `level` | | `id` |
  | Room | `unit` | | `id`, `entity_class` |
  | Equipment | `fixture` | `equipment` | `id`, `entity_class` |
  | Part of a floor | `fixture` | `floor`, `wall`, `door`, `stairs`, `finish`, `furniture`, `lighting`, `service`, `outside` | |
  | Part of the building | `fixture` | `outside`, `roof` | |

  To look into a floor, hide the floors above it and the building's own parts. For a click, go up from the mesh to the first node with `extras`.
- `detail` is `full` for the whole drawing with its outside, furniture and colours. It is `plain`, only floors, walls, rooms and equipment, for a building without a 3D model or while the full drawing is being made.
- `*_estimated: true` marks a measure that was worked out, not measured. `levels_not_shown` lists floors that are missing and why.
- Send the `ETag` back in `If-None-Match`: `304` means nothing changed. `404` means no such building for this token, `502` that Cosysense cannot be reached.
- Version 0.1 is a first draft. IDs stay the same. Fields may be added, so ignore those you do not know.

Outside Home Assistant, read the same files from `https://portal.cosysense.space/api/v1/sites/{site}/buildings/{building}/shape` and `/shape.glb` with an ID token as `Authorization: Bearer`. Your Cosysense contact can tell you how to get one from your refresh token.

## Options

| Option | Default | Range |
| --- | --- | --- |
| Poll interval | 900 s | 60 to 3600 s (hourly while live updates flow) |
| Mark a sensor unavailable after no update for | 3 h | 1 to 48 h |
| Buildings and levels to show | all | any subset |

## How it behaves

- Most sensors report every 15 minutes, so the default poll matches that.
- Live updates: changed readings (power, occupancy, doors and the rest) are pushed to Home Assistant as they arrive, over a secure MQTT connection the integration opens with your token. No port forwarding or public URL is needed. While live updates flow, the poll drops to hourly to catch anything missed. If the connection drops, polling resumes at the configured interval until it is back. The first live update can take about a minute after Home Assistant starts.
- The latest reading of every point is fetched each poll. The sensor list is refreshed hourly; new or removed sensors reload the entry.
- Values arrive calibrated. Gas reported in litres is shown in m³.
- The token is exchanged for a short-lived session on every poll and at least hourly for live updates. If it expires or is revoked, the entities go unavailable and Home Assistant asks for a new token.
- A steady reading can look up to five minutes older than the sensor's last report. That is expected.
- Diagnostics downloads hide the client ID and refresh token.

## Support

Open an issue on this repository. Include a diagnostics download.

## Licence

MIT. See `LICENSE`.
