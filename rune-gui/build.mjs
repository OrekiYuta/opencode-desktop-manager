import { build, context } from "esbuild"
import { cp, mkdir, rm } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const outdir = resolve(root, "dist/gui")
const watch = process.argv.includes("--watch")

async function copyStatic() {
  await mkdir(resolve(outdir, "locales"), { recursive: true })
  await cp(resolve(root, "rune-gui/plugin.toml"), resolve(outdir, "plugin.toml"))
  await cp(resolve(root, "rune-gui/locales"), resolve(outdir, "locales"), { recursive: true })
  await cp(resolve(root, "rune-gui/icons"), resolve(outdir, "icons"), { recursive: true })
}

const copyPlugin = {
  name: "copy-static",
  setup(build) {
    build.onEnd(async (result) => {
      if (result.errors.length === 0) await copyStatic()
    })
  },
}

const options = {
  entryPoints: [resolve(root, "rune-gui/src/init.ts")],
  bundle: true,
  format: "cjs",
  platform: "neutral",
  target: "es2019",
  outfile: resolve(outdir, "init.js"),
  external: ["@opencode/plugin", "@opencode/ui", "@rune/signal"],
  legalComments: "none",
  logLevel: "info",
  logOverride: { "commonjs-variable-in-esm": "silent" },
  plugins: [copyPlugin],
}

await rm(outdir, { recursive: true, force: true })

if (watch) {
  const ctx = await context(options)
  await ctx.watch()
  console.log("watching rune-gui")
} else {
  await build(options)
}
