// On-screen keyboard of the lab. It never takes the focus: letters go straight into the field of
// the other program (ФТ-07). Keys are chosen by gaze (the main process tells which key fired) or
// by mouse for the person assisting. Layout state (language, shift, digits) lives here.
import "@mdi/font/css/materialdesignicons.css";
import { ipcRenderer } from "electron";
import { CHANNELS, type KeyboardKeyLayout, type KeyboardOutput } from "../src/control/view";

type Layout = "ru" | "en" | "digits";

const LETTERS: Record<Exclude<Layout, "digits">, string[]> = {
  ru: ["йцукенгшщзхъ", "фывапролджэ", "ячсмитьбю"],
  en: ["qwertyuiop", "asdfghjkl", "zxcvbnm"]
};
const DIGITS = ["1234567890", '-/:;()«»"', "!?@#%+="];

// Special keys: id → icon (MDI) and what they do.
const SPECIAL: Record<string, { icon: string; title: string }> = {
  shift: { icon: "apple-keyboard-shift", title: "Заглавная" },
  backspace: { icon: "backspace-outline", title: "Стереть" },
  lang: { icon: "web", title: "Русский / английский" },
  digits: { icon: "numeric", title: "Цифры и знаки" },
  space: { icon: "keyboard-space", title: "Пробел" },
  enter: { icon: "keyboard-return", title: "Ввод" },
  collapse: { icon: "chevron-down", title: "Свернуть" }
};

let layout: Layout = "ru";
let lastLetters: Exclude<Layout, "digits"> = "ru";
let shift = false;
const container = document.getElementById("keys") as HTMLDivElement;

function rows(): string[][] {
  const letters = layout === "digits" ? DIGITS : LETTERS[layout];
  return [
    letters[0].split(""),
    letters[1].split(""),
    ["shift", ...letters[2].split(""), ".", "backspace"],
    ["lang", "digits", ",", "space", "?", "enter", "collapse"]
  ];
}

function label(key: string): string {
  if (key.length === 1) return shift ? key.toLocaleUpperCase() : key;
  return "";
}

function render(): void {
  container.innerHTML = "";
  for (const row of rows()) {
    const line = document.createElement("div");
    line.className = "row";
    for (const key of row) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.key = key;
      const special = SPECIAL[key];
      if (special) {
        button.className = `special${key === "space" ? " wide" : ""}`;
        button.title = special.title;
        button.setAttribute("aria-label", special.title);
        button.innerHTML = `<div class="progress"></div><span class="mdi mdi-${special.icon}"></span>`;
        if ((key === "shift" && shift) || (key === "digits" && layout === "digits"))
          button.classList.add("on");
      } else {
        button.innerHTML = `<div class="progress"></div><span></span>`;
        (button.querySelector("span") as HTMLSpanElement).textContent = label(key);
      }
      button.addEventListener("click", () => press(key));
      line.appendChild(button);
    }
    container.appendChild(line);
  }
  requestAnimationFrame(reportLayout);
}

function reportLayout(): void {
  const keys: KeyboardKeyLayout[] = [...container.querySelectorAll("button")].map((button) => {
    const rect = button.getBoundingClientRect();
    return {
      key: button.dataset.key ?? "",
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
  });
  ipcRenderer.send(CHANNELS.keyboardLayout, keys);
}

function output(value: KeyboardOutput): void {
  ipcRenderer.send(CHANNELS.keyboardOutput, value);
}

function press(key: string): void {
  switch (key) {
    case "shift":
      shift = !shift;
      render();
      return;
    case "lang":
      layout = lastLetters = lastLetters === "ru" ? "en" : "ru";
      render();
      return;
    case "digits":
      layout = layout === "digits" ? lastLetters : "digits";
      render();
      return;
    case "backspace":
    case "enter":
      output({ kind: "key", name: key });
      return;
    case "space":
      output({ kind: "text", text: " " });
      return;
    case "collapse":
      output({ kind: "collapse" });
      return;
    default:
      output({ kind: "text", text: label(key) || key });
      if (shift) {
        shift = false; // one capital letter, like phone keyboards
        render();
      }
  }
}

ipcRenderer.on(CHANNELS.keyboardPress, (_event, key: string) => press(key));
ipcRenderer.on(
  CHANNELS.keyboardHighlight,
  (_event, value: { key: string | null; progress: number }) => {
    for (const button of container.querySelectorAll("button")) {
      const progress = button.querySelector(".progress") as HTMLDivElement;
      progress.style.width =
        button.dataset.key === value.key ? `${Math.round(value.progress * 100)}%` : "0";
    }
  }
);

new ResizeObserver(reportLayout).observe(document.body);
render();
