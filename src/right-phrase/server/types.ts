export type RightPhraseMode = "say" | "reply"

interface PhraseOption {
  tone: string
  english: string
  meaning: string
}

export interface RightPhraseResult {
  translation?: string
  options: PhraseOption[]
}
