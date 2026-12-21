export interface ModelTarget {
  id: string
  providerID: string
  name: string
}

export interface ModelProbeResult {
  status: "success" | "error" | "cancelled"
  latency: number
  testedAt: number
  error?: string
}
