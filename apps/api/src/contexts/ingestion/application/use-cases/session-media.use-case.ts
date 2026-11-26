import { Inject, Injectable, Logger } from '@nestjs/common';
import { LECTURE_REGISTRY, type LectureRegistry } from '../../../lectures/application';
import { MEDIA_PROCESSOR, type MediaProcessor } from '../ports/media.port';

/**
 * Builds the class audio from its prepared parts in order (media-worker concat), so players and
 * `?t=` use one global timeline. Rebuild numbers are monotonic: a job older than the latest
 * request is skipped, and a result older than the one in place is never applied.
 * Returns true when new class media was applied (callers notify clients).
 */
@Injectable()
export class RebuildSessionMedia {
  private readonly log = new Logger('RebuildSessionMedia');

  constructor(
    @Inject(LECTURE_REGISTRY) private readonly lectures: LectureRegistry,
    @Inject(MEDIA_PROCESSOR) private readonly media: MediaProcessor,
  ) {}

  async execute(sessionId: string, version: number): Promise<boolean> {
    const latest = await this.lectures.mediaRequested(sessionId);
    if (latest === null || latest > version) return false;
    const timeline = await this.lectures.timelineMedia(sessionId);
    if (!timeline) return false;

    let playbackPath: string | null = null;
    let peaksPath: string | null = null;
    if (timeline.playbackPaths.length === 1) {
      // One part: its own files are the class audio (no copy).
      playbackPath = timeline.playbackPaths[0]!;
      peaksPath = timeline.peaksPaths[0] || null;
    } else if (timeline.playbackPaths.length > 1) {
      const out = await this.media.concat({ sessionId, version, inputs: timeline.playbackPaths });
      playbackPath = out.playback.path;
      peaksPath = out.peaks.path;
    }
    const applied = await this.lectures.recordSessionMedia(sessionId, version, { playbackPath, peaksPath });
    if (applied) this.log.log(`session ${sessionId}: class audio v${version} from ${timeline.playbackPaths.length} part(s)`);
    return applied;
  }
}
