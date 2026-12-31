/** Short side of the exported picture, in pixels. */
export const EXPORT_RESOLUTIONS = [720, 1080, 2160] as const;
export type ExportResolution = (typeof EXPORT_RESOLUTIONS)[number];

export const EXPORT_QUALITIES = ['standard', 'high'] as const;
export type ExportQuality = (typeof EXPORT_QUALITIES)[number];

export type ExportStatus = 'queued' | 'rendering' | 'done' | 'failed';
export type ExportStage = 'preparing' | 'rendering' | 'finishing';

export const isRunning = (job: { status: ExportStatus }): boolean => job.status === 'queued' || job.status === 'rendering';

/** One exported video as the browser sees it. */
export interface ExportJob {
  id: string;
  name: string;
  status: ExportStatus;
  stage: ExportStage | null;
  /** 0 to 1. */
  progress: number;
  error: string | null;
  createdAt: string;
  resolution: ExportResolution;
  quality: ExportQuality;
  width: number;
  height: number;
  fps: number;
  /** Seconds. */
  duration: number;
  /** Bytes, once finished. */
  size: number | null;
  url: string | null;
  /** A picture to show until it plays. */
  coverUrl: string | null;
}
