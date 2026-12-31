import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
const MODULE_ID = "@kittensleepwalk/dsh-multi-workspace";
const SLOT = "plugins.bundle.settings";
const SUBJECT = { kind: "bundle", pkg: { name: MODULE_ID } };

function createReact() {
  const hook = () => {};
  return {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useCallback: hook,
    useEffect: hook,
    useMemo: hook,
    useRef: hook,
    useState: hook,
  };
}

function createDocument() {
  const head = {
    children: [],
    appendChild(node) {
      node.parentNode = head;
      head.children.push(node);
      return node;
    },
    removeChild(node) {
      head.children = head.children.filter((item) => item !== node);
      node.parentNode = null;
      return node;
    },
  };
  const createElement = (tag) => ({
    tagName: tag,
    parentNode: null,
    style: {},
    dataset: {},
    textContent: "",
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    getAttribute() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  });
  return {
    head,
    body: { appendChild() {}, querySelectorAll() { return []; } },
    documentElement: {},
    createElement,
    addEventListener() {},
    removeEventListener() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
}

function load(language) {
  let loaded = null;
  const document = createDocument();
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          loaded = definition;
        },
      },
      localStorage: { getItem() { return null; } },
    },
    navigator: { language },
    document,
    Element: class Element {},
    MutationObserver: class MutationObserver {
      observe() {}
      disconnect() {}
    },
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    setInterval() {
      return 1;
    },
    clearInterval() {},
    console,
  };
  vm.runInNewContext(SOURCE, sandbox, { filename: "lib/client.js" });
  assert.ok(loaded);
  const mod = loaded.factory((id) => {
    assert.equal(id, "react");
    return createReact();
  });
  return { loaded, mod, document };
}

function applyLoaded({ loaded, mod, document }) {
  const registrations = [];
  const injections = [];
  const effects = [];
  const menus = {
    active: {
      getSnapshot() {
        return null;
      },
      subscribe() {
        return () => {};
      },
    },
    registeredKinds: {
      getSnapshot() {
        return ["workspace"];
      },
    },
  };
  const slots = {
    inject(name, factory) {
      injections.push(name);
      if (name !== "conversation.session.header.actions" && name !== SLOT) return () => {};
      return factory();
    },
    register(options, component) {
      registrations.push({ ...options, component, module: loaded.id });
      return () => {};
    },
  };
  const ctx = {
    slots,
    get(name) {
      return name === "contextMenus" ? menus : null;
    },
    effect(fn) {
      effects.push(fn());
    },
  };
  mod.apply(ctx);
  return {
    registrations,
    injections,
    cleanup() {
      for (const dispose of effects.reverse()) {
        if (typeof dispose === "function") dispose();
      }
    },
    document,
  };
}

function flatten(node, output = []) {
  if (node === null || node === undefined || typeof node === "boolean") return output;
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, output);
    return output;
  }
  if (typeof node === "string" || typeof node === "number") {
    output.push({ type: "#text", text: String(node) });
    return output;
  }
  output.push(node);
  for (const child of node.children || []) flatten(child, output);
  return output;
}

test("multi-workspace registers a Chinese header-only plugin page settings entry", () => {
  const loaded = load("zh-CN");
  const applied = applyLoaded(loaded);
  try {
    assert.equal(loaded.loaded.id, MODULE_ID);
    assert.ok(applied.injections.includes(SLOT));
    const section = applied.registrations.find((entry) => entry.name === SLOT);
    assert.ok(section);
    assert.equal(section.id, "dsh-multi-workspace-settings");
    assert.equal(section.order, 140);
    assert.equal(section.module, MODULE_ID);
    assert.equal(section.component, loaded.mod.__test.BundleSettingsPage);
    assert.equal(section.component({}), null);
    assert.equal(section.component({ subject: { kind: "row", pkg: { name: MODULE_ID }, row: { id: "x" } } }), null);
    assert.equal(section.component({ subject: { kind: "bundle", pkg: { name: "@other/plugin" } } }), null);

    const nodes = flatten(section.component({ subject: SUBJECT }));
    const types = nodes.map((node) => node.type);
    const text = nodes.filter((node) => node.type === "#text").map((node) => node.text).join("");
    assert.ok(nodes.some((node) => node.type === "img" && node.props.src === "/dsh-multi-workspace/ui-asset/emblem"));
    assert.ok(nodes.some((node) => node.type === "section" && node.props.className === "dmw-settings-card"));
    assert.ok(nodes.some((node) => node.type === "ol"));
    const emblem = nodes.find((node) => node.type === "span" && node.props["aria-label"] === "我的徽记");
    assert.ok(emblem);
    assert.equal(emblem.props.role, "img");
    assert.equal(nodes.some((node) => node.type === "svg"), false);
    assert.match(text, /^多工作区一个工作区，多份上下文。把文件夹挂到工作区/);
    for (const expected of [
      "打开工作区菜单",
      "选择「工作区设置」。主文件夹始终是第一项，不能移除。",
      "新的会话步骤会沿用更新后的文件夹列表。",
      "收藏区内可直接拖动排序；「移出收藏区」把工作区移出收藏区，",
      "「收藏区置顶」只调整收藏区内的顺序，不会重复加入收藏区，",
    ]) {
      assert.ok(text.includes(expected));
    }
    assert.equal(types.some((type) => ["button", "input", "select", "textarea", "form", "a"].includes(type)), false);
    assert.ok(applied.document.head.children.some((node) => node.tagName === "style"));
  } finally {
    applied.cleanup();
  }
});

test("multi-workspace renders English copy for its own bundle only", () => {
  const loaded = load("en-US");
  const applied = applyLoaded(loaded);
  try {
    const section = applied.registrations.find((entry) => entry.name === SLOT);
    assert.ok(section);
    assert.equal(section.component({ subject: { kind: "bundle", pkg: { name: "@other/plugin" } } }), null);
    const text = flatten(section.component({ subject: SUBJECT }))
      .filter((node) => node.type === "#text")
      .map((node) => node.text)
      .join("");
    assert.match(text, /^Multi-workspaceOne workspace, many contexts\.Attach folders to a workspace/);
    assert.ok(text.includes("Choose Workspace settings. The primary folder always stays first and cannot be removed."));
    assert.ok(text.includes("Favorites can be reordered by dragging inside the favorites area."));
    assert.ok(text.includes("Top of favorites only reorders within the favorites area without adding it again"));
  } finally {
    applied.cleanup();
  }
});

test("pin menu labels switch between the pinned and unpinned vocabularies", () => {
  const zh = load("zh-CN");
  const labels = zh.mod.__test.labelFor;
  assert.equal(labels("pin", false), "移入收藏区");
  assert.equal(labels("pin", true), "移出收藏区");
  assert.equal(labels("pin-top", false), "普通区置顶");
  assert.equal(labels("pin-top", true), "收藏区置顶");
  const en = load("en-US");
  const enLabels = en.mod.__test.labelFor;
  assert.equal(enLabels("pin", false), "Add to favorites");
  assert.equal(enLabels("pin", true), "Remove from favorites");
  assert.equal(enLabels("pin-top", false), "Top of normal");
  assert.equal(enLabels("pin-top", true), "Top of favorites");
  const icons = zh.mod.__test.ICON_BODY;
  assert.match(icons["pin-enter"], /M2\.75 2\.75h10\.5/);
  assert.match(icons["pin-leave"], /M2\.75 13\.25h10\.5/);
  assert.notEqual(icons["pin-enter"], icons["pin-leave"]);
  assert.equal(icons["pin-top"], icons.pin);
});
