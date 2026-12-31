/** Cosysense 3D card: one building in 3D with its live readings.
 *
 * It reads one open file, the building as glTF, and draws whatever is in it: each node says in its `extras` what it is.
 * Nothing here is particular to Cosysense but the addresses. The README describes the file, for a card of your own. */

const TYPE = "cosysense-3d-card";
const RECHECK_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const CLICK_PX = 6;
const TEXT = {
  loading: "Loading the 3D view…",
  missing: "This building is not drawn in Cosysense yet.",
  none: "No Cosysense building to show. Add the Cosysense integration first.",
  unknown: "Cosysense has no building with this name or ID.",
  unreachable: "Cosysense cannot be reached. The 3D view comes back by itself.",
  failed: "The 3D view could not start in this browser.",
  silent: "No current readings.",
  whole: "Whole building",
};
/** What hides the rooms behind it: a click on one of these is not a click on a room. */
const SHELL = ["wall", "outside", "roof"];

const loadThree = () => import(new URL(`cosysense-three.js${new URL(import.meta.url).search}`, import.meta.url).href);
const isElement = ({ feature_type, category, id }) => !!id && (feature_type === "unit" || category === "equipment");

class Cosysense3dCard extends HTMLElement {
  static getStubConfig() {
    return {};
  }

  static getConfigForm() {
    return {
      schema: [{ name: "building", selector: { text: {} } }, { name: "title", selector: { text: {} } }],
      computeLabel: ({ name }) => ({ building: "Building", title: "Title" })[name],
      computeHelper: ({ name }) => (name === "building" ? "Its name in Cosysense. Leave empty to show your first building." : undefined),
    };
  }

  setConfig(config) {
    for (const key of ["building", "title"]) {
      if (config[key] !== undefined && typeof config[key] !== "string") throw new Error(`"${key}" must be text`);
    }
    const isOther = this._config && this._config.building !== config.building;
    this._config = config;
    if (!this.shadowRoot) this._build();
    this._card.header = config.title || undefined;
    if (isOther) this._restart();
  }

  set hass(hass) {
    const isFirst = !this._hass;
    this._hass = hass;
    if (isFirst && this.isConnected) this._restart();
  }

  /** Home Assistant's word for where the card is; in a grid or panel the height is given. */
  set layout(layout) {
    this.toggleAttribute("sized", layout === "grid" || layout === "panel");
  }

  getCardSize() {
    return 10;
  }

  getGridOptions() {
    return { columns: "full", rows: 8, min_columns: 6, min_rows: 5 };
  }

  connectedCallback() {
    this._onVisible = () => document.visibilityState === "visible" && this._check();
    document.addEventListener("visibilitychange", this._onVisible);
    if (this._hass) this._restart();
  }

  disconnectedCallback() {
    document.removeEventListener("visibilitychange", this._onVisible);
    this._stop();
  }

  _build() {
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: block; height: 100%; }
        ha-card { height: 100%; display: flex; flex-direction: column; overflow: hidden; }
        #place { position: relative; flex: 1; min-height: 440px; }
        :host([sized]) #place { min-height: 0; }
        canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: grab; outline-offset: -2px; }
        p { margin: 0; color: var(--secondary-text-color); }
        #status { position: absolute; inset: 0; padding: 16px; display: grid; place-items: center; text-align: center; }
        #status:empty, nav:empty, aside[hidden] { display: none; }
        nav { position: absolute; top: 12px; left: 12px; right: 12px; display: flex; flex-wrap: wrap; gap: 6px; pointer-events: none; }
        button { font: inherit; font-size: 14px; min-height: 36px; padding: 0 12px; border-radius: 18px; cursor: pointer; pointer-events: auto;
          color: var(--primary-text-color); background: var(--card-background-color); border: 1px solid var(--divider-color); }
        button[aria-pressed="true"] { color: var(--text-primary-color); background: var(--primary-color); border-color: var(--primary-color); }
        aside { position: absolute; left: 12px; bottom: 12px; max-width: min(320px, calc(100% - 24px)); max-height: 50%; overflow: auto; box-sizing: border-box; padding: 12px 16px;
          color: var(--primary-text-color); background: var(--card-background-color); border: 1px solid var(--divider-color); border-radius: 12px; }
        h3 { margin: 0 32px 6px 0; font-size: 16px; font-weight: 500; }
        #close { position: absolute; top: 6px; right: 6px; min-height: 32px; width: 32px; padding: 0; border: 0; }
        dl { margin: 0; display: grid; grid-template-columns: 1fr auto; gap: 4px 16px; }
        dt { color: var(--secondary-text-color); }
        dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
      </style>
      <ha-card><div id="place">
        <p id="status" role="status"></p><nav aria-label="Floors"></nav>
        <aside aria-live="polite" hidden><h3></h3><button id="close" aria-label="Close">✕</button><dl></dl><p></p></aside>
      </div></ha-card>`;
    const find = (selector) => this.shadowRoot.querySelector(selector);
    [this._card, this._place, this._status, this._floors, this._panel] = ["ha-card", "#place", "#status", "nav", "aside"].map(find);
    find("#close").addEventListener("click", () => this._select(null));
  }

  _stop() {
    clearTimeout(this._timer);
    this._run = null;
    if (this._card) this._clear("");
  }

  _restart() {
    if (!this._card) return;
    this._stop();
    this._run = {};
    this._say(TEXT.loading);
    this._check();
  }

  _say(text) {
    this._status.textContent = text;
  }

  /** Asks for the current file, and draws it when it is not the one on screen. */
  async _check() {
    const run = this._run;
    if (!run || run.isChecking) return;
    run.isChecking = true;
    clearTimeout(this._timer);
    let wait = RECHECK_MS;
    try {
      const { buildings } = await this._hass.callWS({ type: "cosysense/buildings" });
      const asked = this._config.building?.trim().toLowerCase();
      const building = asked ? buildings.find((b) => b.building_uuid === asked || b.name.toLowerCase() === asked) : buildings[0];
      if (run !== this._run) return;
      if (building) await this._load(run, building);
      else this._clear(asked ? TEXT.unknown : TEXT.none);
    } catch (error) {
      if (run !== this._run) return;
      console.warn("cosysense-3d-card", error);
      wait = RETRY_MS;
      // what is drawn stays; it is only no longer checked
      if (!this._model) this._say(TEXT.unreachable);
    } finally {
      run.isChecking = false;
      if (run === this._run) this._timer = setTimeout(() => this._check(), wait);
    }
  }

  async _load(run, building) {
    const path = `/api/cosysense/sites/${building.site_uuid}/buildings/${building.building_uuid}/shape.glb`;
    const response = await this._hass.fetchWithAuth(path, { cache: "no-cache" });
    if (run !== this._run) return;
    if (response.status === 404) return this._clear(TEXT.missing);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const etag = response.headers.get("ETag");
    if (this._model && etag && etag === this._etag) return;
    const file = await response.arrayBuffer();
    this._three ??= await loadThree();
    const { scene } = await new this._three.GLTFLoader().parseAsync(file, "");
    if (run !== this._run) return;
    if (this._building?.building_uuid !== building.building_uuid) this._clear("");
    if (!this._renderer && !this._openStage()) return this._clear(TEXT.failed);
    this._etag = etag;
    this._building = building;
    this._show(scene);
  }

  _clear(text) {
    this._select(null);
    this._floors.replaceChildren();
    this._drop();
    this._resize?.disconnect();
    this._controls?.dispose();
    this._renderer?.dispose();
    this._renderer?.forceContextLoss();
    this._renderer?.domElement.remove();
    this._renderer = this._controls = this._building = this._etag = this._level = null;
    this._say(text);
  }

  /** Frees the drawn building, which the browser does not do by itself. */
  _drop() {
    this._model?.traverse(({ geometry, material }) => {
      geometry?.dispose();
      material?.map?.dispose();
      material?.dispose();
    });
    this._model?.removeFromParent();
    this._model = null;
  }

  _openStage() {
    const T = this._three;
    try {
      this._renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    } catch (error) {
      console.warn("cosysense-3d-card", error);
      return false;
    }
    const canvas = this._renderer.domElement;
    this._renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this._renderer.shadowMap.enabled = true;
    this._renderer.shadowMap.autoUpdate = false;
    this._scene = new T.Scene();
    this._sun = new T.DirectionalLight(0xfff4e5, 2.4);
    this._sun.castShadow = true;
    this._sun.shadow.mapSize.set(2048, 2048);
    this._sun.shadow.normalBias = 0.05;
    this._scene.add(new T.HemisphereLight(0xffffff, 0xb8b0a4, 1.8), this._sun, this._sun.target);
    this._camera = new T.PerspectiveCamera(40, 1, 0.1, 2000);
    this._controls = new T.OrbitControls(this._camera, canvas);
    this._controls.maxPolarAngle = Math.PI / 2 - 0.03;
    this._controls.addEventListener("change", () => this._draw());
    let from = null;
    canvas.addEventListener("pointerdown", ({ clientX, clientY }) => (from = [clientX, clientY]));
    canvas.addEventListener("pointerup", ({ clientX, clientY }) => {
      if (from && Math.hypot(clientX - from[0], clientY - from[1]) < CLICK_PX) this._select(this._elementAt(clientX, clientY));
      from = null;
    });
    this._place.prepend(canvas);
    this._fit();
    this._resize = new ResizeObserver(() => this._fit());
    this._resize.observe(this._place);
    return true;
  }

  _fit() {
    const { clientWidth: width, clientHeight: height } = this._place;
    if (!width || !height) return;
    this._renderer.setSize(width, height, false);
    this._camera.aspect = width / height;
    this._camera.updateProjectionMatrix();
    this._draw();
  }

  /** Only when something changed: a dashboard stays open all day. */
  _draw() {
    this._frame ??= requestAnimationFrame(() => {
      this._frame = null;
      if (this._renderer) this._renderer.render(this._scene, this._camera);
    });
  }

  _show(scene) {
    const isFirst = !this._model;
    const selected = this._selected?.userData.id;
    this._drop();
    this._model = scene;
    scene.traverse((object) => {
      if (object.isMesh) object.castShadow = object.receiveShadow = !object.material.transparent;
    });
    this._scene.add(scene);
    this._parts = scene.children.length === 1 ? scene.children[0].children : scene.children;
    const levels = this._parts.filter(({ userData }) => userData.feature_type === "level").sort((a, b) => a.position.y - b.position.y);
    if (!levels.length) return this._clear(TEXT.missing);
    this._say("");
    this._renderer.domElement.setAttribute("aria-label", `3D view of ${this._building.name}`);
    this._levels = levels;
    this._pickLevel(levels.some(({ userData }) => userData.id === this._level) ? this._level : null);
    if (isFirst) this._lookAt();
    let again = null;
    if (selected) scene.traverse((node) => { if (node.userData.id === selected) again = node; });
    this._select(again);
  }

  /** The whole building from the side, or the picked floor from higher up, where its walls hide less. */
  _lookAt() {
    const T = this._three;
    this._model.updateWorldMatrix(true, true);
    // the house, not a garden that lies to one side
    const box = this._parts.filter((part) => part.visible && (this._level ? part.userData.id === this._level : part.userData.category !== "outside")).reduce((all, level) => all.expandByObject(level), new T.Box3());
    const { center, radius } = box.getBoundingSphere(new T.Sphere());
    const reach = radius / Math.sin((this._camera.fov / 2) * (Math.PI / 180)) / Math.min(1, this._camera.aspect);
    this._camera.position.copy(center).addScaledVector(new T.Vector3(...(this._level ? [0.25, 1.1, 0.6] : [0.55, 0.6, 0.75])).normalize(), reach);
    this._controls.target.copy(center);
    this._controls.maxDistance = reach * 3;
    // a near plane far out tells surfaces a few millimetres apart from each other
    Object.assign(this._camera, { near: reach / 50, far: reach * 6 });
    this._camera.updateProjectionMatrix();
    this._controls.minDistance = reach / 10;
    this._controls.update();
    if (this._level) return;
    this._sun.target.position.copy(center);
    this._sun.position.copy(center).add(new T.Vector3(0.5, 1, 0.35).normalize().multiplyScalar(radius * 2));
    Object.assign(this._sun.shadow.camera, { left: -radius * 1.5, right: radius * 1.5, top: radius * 1.5, bottom: -radius * 1.5, near: 0, far: radius * 5 });
    this._sun.shadow.camera.updateProjectionMatrix();
  }

  /** One floor from above, with those over it and the roof taken off; null for the whole building. */
  _pickLevel(id) {
    this._level = id;
    const at = this._levels.findIndex(({ userData }) => userData.id === id);
    for (const part of this._parts) part.visible = at < 0 || (this._levels.includes(part) && this._levels.indexOf(part) <= at);
    this._floors.replaceChildren(...[{ name: TEXT.whole, userData: { id: null } }, ...this._levels.toReversed()]
      .filter(({ userData }) => userData.id !== undefined).map((level) => {
        const button = Object.assign(document.createElement("button"), { textContent: level.userData.name ?? level.name });
        button.setAttribute("aria-pressed", String(level.userData.id === id));
        button.addEventListener("click", () => {
          this._select(null);
          this._pickLevel(level.userData.id);
          this._lookAt();
        });
        return button;
      }));
    this._renderer.shadowMap.needsUpdate = true;
    this._draw();
  }

  /** The room or item under a point of the screen; a chair stands for the room it is in. */
  _elementAt(clientX, clientY) {
    const T = this._three;
    const { left, top, width, height } = this._renderer.domElement.getBoundingClientRect();
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(((clientX - left) / width) * 2 - 1, 1 - ((clientY - top) / height) * 2), this._camera);
    const isShown = (object) => !object || (object.visible && isShown(object.parent));
    const partOf = (object) => (!object || object.userData.feature_type ? object : partOf(object.parent));
    // on a picked floor a wall is only in the way
    const inTheWay = ({ part }) => this._level && SHELL.includes(part?.userData.category);
    const hits = () => ray.intersectObject(this._model, true).filter(({ object }) => isShown(object)).map((hit) => ({ point: hit.point, part: partOf(hit.object) })).filter((hit) => !inTheWay(hit));
    const [first] = hits();
    if (!first?.part || isElement(first.part.userData)) return first?.part ?? null;
    if (SHELL.includes(first.part.userData.category)) return null;
    ray.set(first.point.setY(first.point.y + 0.01), new T.Vector3(0, -1, 0));
    return hits().find(({ part }) => part?.userData.feature_type === "unit" && part.userData.id)?.part ?? null;
  }

  _select(node) {
    this._live?.then((unsubscribe) => unsubscribe()).catch(() => {});
    this._live = null;
    this._paint?.();
    this._paint = null;
    this._selected = node;
    this._panel.hidden = !node;
    if (!node) return this._draw();
    const lit = [];
    // a room is lit just over its floor finish, which would hide it
    const lift = node.userData.feature_type === "unit" ? 0.05 : 0;
    node.traverse((mesh) => {
      if (!mesh.isMesh) return;
      const plain = mesh.material;
      mesh.material = plain.clone();
      mesh.material.color.set(0x1e88e5);
      mesh.material.emissive.set(0x1e88e5);
      mesh.material.emissiveIntensity = 0.3;
      if (lift) Object.assign(mesh.material, { transparent: true, opacity: 0.6 });
      mesh.position.y += lift;
      lit.push([mesh, plain]);
    });
    this._paint = () => lit.forEach(([mesh, plain]) => {
      mesh.material.dispose();
      mesh.material = plain;
      mesh.position.y -= lift;
    });
    this._draw();
    this._panel.querySelector("h3").textContent = node.userData.name ?? node.name;
    this._tell([]);
    this._live = this._hass.connection.subscribeMessage(
      ({ points }) => node === this._selected && this._tell(points),
      { type: "cosysense/live", site_uuid: this._building.site_uuid, element: node.userData.id },
    );
    this._live.catch((error) => console.warn("cosysense-3d-card", error));
  }

  _tell(points) {
    const number = new Intl.NumberFormat(this._hass.locale?.language, { maximumFractionDigits: 1 });
    this._panel.querySelector("dl").replaceChildren(...points.flatMap(({ name, value, unit }) => [
      Object.assign(document.createElement("dt"), { textContent: name }),
      Object.assign(document.createElement("dd"), { textContent: [number.format(value), unit].filter(Boolean).join(" ") }),
    ]));
    this._panel.querySelector("p").textContent = points.length ? "" : TEXT.silent;
  }
}

if (!customElements.get(TYPE)) {
  customElements.define(TYPE, Cosysense3dCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: TYPE,
    name: "Cosysense 3D building",
    description: "A building in 3D with its live readings, always as it is in Cosysense now.",
    preview: false,
    documentationURL: "https://github.com/cosysense/homeassistant-cosysense#3d-view",
  });
}
