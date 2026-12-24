import { createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SOURCE = join(HERE, "helper", "OfficeHelper.cs");
const REFERENCES = [
  "System.dll",
  "System.Core.dll",
  "Microsoft.CSharp.dll",
  "System.Drawing.dll",
  "System.Windows.Forms.dll",
  "System.Web.Extensions.dll"
];

function frameworkDir() {
  const windir = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  for (const arch of ["Framework64", "Framework"]) {
    const dir = join(windir, "Microsoft.NET", arch, "v4.0.30319");
    if (existsSync(join(dir, "csc.exe"))) return dir;
  }
  throw new Error("未找到 .NET Framework 4 的 csc.exe；请启用 .NET Framework 4.8。");
}

function cacheRoot() {
  const configured = process.env.DSH_WPS_LOCAL_AI_CACHE;
  if (configured) return configured;
  return join(fileURLToPath(new URL("..", import.meta.url)), ".cache", "helper");
}

let building;
export async function ensureHelperExe() {
  building ??= (async () => {
    const code = await readFile(SOURCE);
    const hash = createHash("sha256").update(code).digest("hex").slice(0, 12);
    const dir = join(cacheRoot(), `helper-${hash}`);
    const exe = join(dir, "office-helper.exe");
    if (existsSync(exe)) return exe;

    await mkdir(dir, { recursive: true });
    const fw = frameworkDir();
    const temp = join(dir, `build-${process.pid}-${Date.now()}.exe`);
    const args = [
      "-nologo",
      "-optimize+",
      "-target:exe",
      `-out:${temp}`,
      ...REFERENCES.map((ref) => `-r:${ref}`),
      SOURCE
    ];

    await new Promise((resolve, reject) => {
      execFile(join(fw, "csc.exe"), args, { windowsHide: true, timeout: 120000 }, (error, stdout) => {
        if (error) reject(new Error(`编译 OfficeHelper.cs 失败：${String(stdout).trim() || error.message}`));
        else resolve();
      });
    });

    try {
      await rename(temp, exe);
    } catch (error) {
      await rm(temp, { force: true });
      if (!existsSync(exe)) throw error;
    }
    return exe;
  })();
  try {
    return await building;
  } catch (error) {
    building = undefined;
    throw error;
  }
}

export class OfficeHelper {
  #child;
  #starting;
  #pending = new Map();
  #buffer = "";
  #nextId = 0;

  async ensure() {
    if (this.#child && this.#child.exitCode === null) return this.#child;
    this.#starting ??= this.#start().catch((error) => {
      this.#starting = undefined;
      throw error;
    });
    return this.#starting;
  }

  async #start() {
    const exe = await ensureHelperExe();
    const child = spawn(exe, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.#buffer = "";

    let ready;
    const readyPromise = new Promise((resolve, reject) => {
      ready = resolve;
      child.once("error", reject);
      setTimeout(() => reject(new Error("Office helper 启动超时")), 15000).unref();
    });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      this.#buffer += chunk;
      let index;
      while ((index = this.#buffer.indexOf("\n")) >= 0) {
        const line = this.#buffer.slice(0, index).trim();
        this.#buffer = this.#buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.event === "ready") {
          ready?.();
          continue;
        }
        const entry = this.#pending.get(message.id);
        if (!entry) continue;
        this.#pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.ok) entry.resolve(message.result ?? null);
        else entry.reject(Object.assign(new Error(message.error || "Office helper error"), { code: message.code || "ERROR" }));
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (process.env.DSH_OFFICE_DEBUG !== "1") return;
      try {
        appendFileSync(join(cacheRoot(), "helper-stderr.log"), `[${new Date().toISOString()}] ${chunk}`);
      } catch { /* diagnostics only */ }
    });
    child.on("exit", (code) => {
      if (this.#child === child) this.#child = undefined;
      this.#starting = undefined;
      for (const [id, entry] of this.#pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`Office helper 退出：${code}`));
        this.#pending.delete(id);
      }
    });

    await readyPromise;
    this.#child = child;
    return child;
  }

  async call(cmd, args = {}, timeoutMs = 30000) {
    const child = await this.ensure();
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Office helper 在 ${cmd} 上超时`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`);
    });
  }
}
