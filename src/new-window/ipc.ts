import { Ipc } from "@opencode/plugin/gui/main"

export const NewWindowIpc = Ipc.define({
  id: "opencode-desktop-manager.new-window",
  methods: { open: {} },
})
