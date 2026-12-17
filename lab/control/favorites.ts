// "Избранное": sections for programs, sites, folders and files. Favourites on top (any shortcut can
// be added), frequently used below. Every tile is chosen by gaze (the main process says which tile
// fired) or by mouse for the person assisting.
import "@mdi/font/css/materialdesignicons.css";
import { ipcRenderer } from "electron";
import type { FavoriteSection, FavoriteView } from "../src/control/favorites";
import { CHANNELS, type KeyboardKeyLayout } from "../src/control/view";

const SECTIONS: { section: FavoriteSection; icon: string; title: string }[] = [
  { section: "programs", icon: "apps", title: "Программы" },
  { section: "sites", icon: "web", title: "Сайты" },
  { section: "folders", icon: "folder", title: "Папки" },
  { section: "files", icon: "file-document", title: "Файлы" }
];
const PAGE = 15;

let section: FavoriteSection = "programs";
let mode: "browse" | "add" | "remove" = "browse";
let page = 0;
let data: { favorites: FavoriteView[]; frequent: FavoriteView[] } = { favorites: [], frequent: [] };
let choices: FavoriteView[] = [];
const actions = new Map<string, () => void | Promise<void>>();

const tabs = document.getElementById("tabs") as HTMLDivElement;
const bar = document.getElementById("bar") as HTMLDivElement;
const content = document.getElementById("content") as HTMLDivElement;

function tile(key: string, icon: string, title: string, name?: string, image?: string | null) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.key = key;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.innerHTML = `<div class="progress"></div>`;
  if (image) {
    const img = document.createElement("img");
    img.src = image;
    img.alt = "";
    button.appendChild(img);
  } else {
    const glyph = document.createElement("i");
    glyph.className = `mdi mdi-${icon}`;
    button.appendChild(glyph);
  }
  if (name) {
    const label = document.createElement("span");
    label.className = "name";
    label.textContent = name;
    button.appendChild(label);
  }
  button.addEventListener("click", () => void press(key));
  return button;
}

function itemTile(key: string, item: FavoriteView) {
  const icon = { programs: "application", sites: "web", folders: "folder", files: "file-document" }[
    item.section
  ];
  const button = tile(key, icon, item.name, item.name, item.icon);
  button.classList.add("item");
  return button;
}

function heading(icon: string, title: string) {
  const element = document.createElement("div");
  element.className = "heading";
  element.innerHTML = `<i class="mdi mdi-${icon}"></i>`;
  element.title = title;
  return element;
}

function grid(buttons: HTMLButtonElement[], emptyText?: string) {
  const element = document.createElement("div");
  element.className = "grid";
  for (const button of buttons) element.appendChild(button);
  if (!buttons.length && emptyText) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = emptyText;
    element.appendChild(empty);
  }
  return element;
}

function render(): void {
  actions.clear();
  document.body.classList.toggle("removing", mode === "remove");
  tabs.innerHTML = "";
  for (const s of SECTIONS) {
    const button = tile(`tab:${s.section}`, s.icon, s.title);
    button.classList.toggle("on", s.section === section);
    actions.set(`tab:${s.section}`, () => switchSection(s.section));
    tabs.appendChild(button);
  }

  bar.innerHTML = "";
  const title = document.createElement("div");
  title.className = "title";
  const current = SECTIONS.find((s) => s.section === section)!;
  title.innerHTML = `<i class="mdi mdi-${mode === "add" ? "star-plus-outline" : current.icon}"></i>`;
  title.append(mode === "add" ? `${current.title}: добавить` : current.title);
  bar.appendChild(title);
  if (mode === "add") {
    bar.appendChild(tile("back", "arrow-left-bold", "Назад"));
    actions.set("back", () => setMode("browse"));
  } else {
    const remove = tile("remove-mode", "delete-outline", "Убрать из избранного");
    remove.classList.toggle("on", mode === "remove");
    bar.appendChild(remove);
    actions.set("remove-mode", () => setMode(mode === "remove" ? "browse" : "remove"));
  }
  bar.appendChild(tile("close", "close-thick", "Закрыть"));
  actions.set("close", () => ipcRenderer.send(CHANNELS.favClose));

  content.innerHTML = "";
  if (mode === "add") renderChoices();
  else renderBrowse();
  requestAnimationFrame(reportLayout);
}

function renderBrowse(): void {
  const favorites = data.favorites.map((item, index) => {
    const key = `fav:${index}`;
    actions.set(key, async () => {
      if (mode === "remove") {
        await ipcRenderer.invoke(CHANNELS.favRemove, item.id);
        await load();
      } else if (await ipcRenderer.invoke(CHANNELS.favOpen, item))
        ipcRenderer.send(CHANNELS.favClose);
    });
    return itemTile(key, item);
  });
  if (mode !== "remove") {
    favorites.push(tile("add", "plus", "Добавить в избранное"));
    actions.set("add", () => setMode("add"));
  }
  content.appendChild(heading("star", "Избранное"));
  content.appendChild(grid(favorites));
  if (mode === "remove") return;
  const frequent = data.frequent.slice(0, 5).map((item, index) => {
    const key = `freq:${index}`;
    actions.set(key, async () => {
      if (await ipcRenderer.invoke(CHANNELS.favOpen, item)) ipcRenderer.send(CHANNELS.favClose);
    });
    return itemTile(key, item);
  });
  content.appendChild(heading("history", "Часто используемые"));
  content.appendChild(grid(frequent, "Появится, когда вы что-нибудь откроете отсюда"));
}

function renderChoices(): void {
  const pages = Math.max(1, Math.ceil(choices.length / PAGE));
  page = Math.min(page, pages - 1);
  const buttons = choices.slice(page * PAGE, page * PAGE + PAGE).map((item, index) => {
    const key = `choice:${index}`;
    actions.set(key, async () => {
      await ipcRenderer.invoke(CHANNELS.favAdd, item);
      await setMode("browse");
    });
    return itemTile(key, item);
  });
  if (section === "sites") {
    buttons.unshift(tile("clipboard", "clipboard-arrow-down-outline", "Адрес из буфера обмена"));
    actions.set("clipboard", async () => {
      if (await ipcRenderer.invoke(CHANNELS.favAddClipboard)) await setMode("browse");
    });
  }
  if (page > 0) {
    buttons.push(tile("prev", "chevron-left", "Назад по списку"));
    actions.set("prev", () => {
      page--;
      render();
    });
  }
  if (page < pages - 1) {
    buttons.push(tile("next", "chevron-right", "Дальше по списку"));
    actions.set("next", () => {
      page++;
      render();
    });
  }
  content.appendChild(grid(buttons, "Нечего добавить"));
}

async function load(): Promise<void> {
  data = await ipcRenderer.invoke(CHANNELS.favData, section);
  render();
}

async function switchSection(next: FavoriteSection): Promise<void> {
  section = next;
  mode = "browse";
  page = 0;
  await load();
}

async function setMode(next: typeof mode): Promise<void> {
  mode = next;
  page = 0;
  if (next === "add") choices = await ipcRenderer.invoke(CHANNELS.favChoices, section);
  if (next === "browse") await load();
  else render();
}

async function press(key: string): Promise<void> {
  await actions.get(key)?.();
}

function reportLayout(): void {
  const keys: KeyboardKeyLayout[] = [...document.querySelectorAll("button")].map((button) => {
    const rect = button.getBoundingClientRect();
    return {
      key: button.dataset.key ?? "",
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
  });
  ipcRenderer.send(CHANNELS.favLayout, keys);
}

ipcRenderer.on(CHANNELS.favPress, (_event, key: string) => void press(key));
ipcRenderer.on(CHANNELS.favShown, () => void switchSection(section));
ipcRenderer.on(CHANNELS.favHighlight, (_event, value: { key: string | null; progress: number }) => {
  for (const button of document.querySelectorAll("button")) {
    const progress = button.querySelector(".progress") as HTMLDivElement | null;
    if (progress)
      progress.style.width =
        button.dataset.key === value.key ? `${Math.round(value.progress * 100)}%` : "0";
  }
});

new ResizeObserver(reportLayout).observe(document.body);
void load();
