import type { Base, BackdropSettings, ThemeChoice } from './backdrop'

export type BackdropState = {
  settings: BackdropSettings
  image: { name: string; width: number; height: number } | null
  thumbnail: string | null
  applied: string | null
  writable: boolean
  themes: Record<Base, ThemeChoice[]>
  missingColors: Base[]
}

export type UploadPart = { part: string; type: string; size: number }

declare module 'orca' {
  interface PluginRequests {
    'state.get': { output: BackdropState }
    'upload.begin': {
      input: { name: string; width: number; height: number; parts: UploadPart[] }
      output: { uploadId: string; chunkSize: number }
    }
    'upload.chunk': {
      input: { uploadId: string; part: string; offset: number; data: string }
      output: { received: number }
    }
    'upload.commit': { input: { uploadId: string }; output: BackdropState }
    'backdrop.reset': { output: BackdropState }
    'settings.apply': { input: Partial<BackdropSettings>; output: BackdropState }
  }
  interface PluginPanelEvents {
    'state.changed': BackdropState
  }
}
