import { Ipc } from "@opencode/plugin/gui/main"

export const DockWindowIpc = Ipc.define({
  id: "opencode-desktop-manager.dock-window",
  methods: { dock: {} },
})
