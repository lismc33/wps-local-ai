import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FILE = join(ROOT, ".cache", "conversations.json");
const MAX_MESSAGES = 40;

async function loadAll() {
  try {
    const text = await readFile(FILE, "utf8");
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function saveAll(all) {
  await mkdir(dirname(FILE), { recursive: true });
  await writeFile(FILE, JSON.stringify(all, null, 2), "utf8");
}

function keyOf(app, sessionId) {
  return `${app}:${sessionId}`;
}

export async function readHistory(app, sessionId, limit = MAX_MESSAGES) {
  if (!sessionId) return [];
  const all = await loadAll();
  const messages = all[keyOf(app, sessionId)] || [];
  return Array.isArray(messages) ? messages.slice(-limit) : [];
}

export async function appendHistory(app, sessionId, messages) {
  if (!sessionId || !Array.isArray(messages) || messages.length === 0) return;
  const all = await loadAll();
  const key = keyOf(app, sessionId);
  const existing = Array.isArray(all[key]) ? all[key] : [];
  all[key] = [...existing, ...messages].slice(-MAX_MESSAGES);
  await saveAll(all);
}
