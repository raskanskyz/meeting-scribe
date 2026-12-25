export interface ScreenCapture {
  stream: MediaStream;
  recorder: MediaRecorder;
  mixCtx?: AudioContext;
}

export const screenFailureWarning = (e: unknown) =>
  `Screen recording failed: ${e instanceof Error ? e.message : e}. Grant Screen Recording to Meeting Scribe in System Settings → Privacy & Security.`;

export function releaseScreenCapture(c: {
  stream?: MediaStream;
  mixCtx?: AudioContext;
}): void {
  c.stream?.getTracks().forEach((t) => t.stop());
  void c.mixCtx?.close().catch(() => {});
}

/**
 * Opens the screen stream and its recorder without starting it. Once the
 * stream is open, any later failure releases the stream and the mix context
 * before rethrowing: the caller only learns about a capture it can stop, so a
 * failed setup never leaves the screen-recording indicator on for the rest of
 * the meeting.
 */
export async function openScreenCapture(
  sourceId: string,
  audioStreams: MediaStream[],
  onChunk: (data: Blob) => void,
  onEnded: () => void,
): Promise<ScreenCapture> {
  const video = {
    // Electron's desktop-capture constraints predate the standard types
    // ponytail: modest caps - meeting capture needs legibility, not 30fps/5K
    mandatory: {
      chromeMediaSource: "desktop",
      chromeMediaSourceId: sourceId,
      maxWidth: 2560,
      maxHeight: 1600,
      maxFrameRate: 10,
    },
  } as unknown as MediaTrackConstraints;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video,
  });
  let mixCtx: AudioContext | undefined;
  try {
    stream.getVideoTracks()[0].onended = onEnded;
    // the video gets the meeting sound too: mix both stems into one
    // audio track on a separate context for the video recording
    try {
      mixCtx = new AudioContext();
      const dest = mixCtx.createMediaStreamDestination();
      audioStreams.forEach((s) =>
        mixCtx!.createMediaStreamSource(s).connect(dest),
      );
      dest.stream.getAudioTracks().forEach((a) => stream.addTrack(a));
    } catch {
      /* a silent video beats no video */
    }
    const recorder = new MediaRecorder(stream, {
      mimeType: "video/webm",
      videoBitsPerSecond: 2_500_000,
    });
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) onChunk(e.data);
    };
    return { stream, recorder, mixCtx };
  } catch (e) {
    releaseScreenCapture({ stream, mixCtx });
    throw e;
  }
}

export function startScreenCapture(c: ScreenCapture, chunkMs: number): void {
  try {
    c.recorder.start(chunkMs);
  } catch (e) {
    releaseScreenCapture(c);
    throw e;
  }
}
