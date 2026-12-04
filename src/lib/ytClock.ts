/**
* The YouTube window owns its own <video>. The main window reads this mutable clock the same way
* it reads engine.position(), so the seek bar stays cheap: no React state for the moving thumb.
* The store refreshes it once a second while a video is open; between refreshes the clock is
* extrapolated locally, otherwise every highlight and the seek bar lag a second behind the audio.
*/
export const ytClock = { time: 0, duration: 0, at: 0, playing: false, rate: 1 }

/** Media time right now: the last report plus the wall clock since it arrived. */
export function ytPosition(): number {
 if (!ytClock.playing) return ytClock.time
 const raw = ytClock.time + ((performance.now() - ytClock.at) / 1000) * ytClock.rate
 return ytClock.duration > 0 ? Math.min(raw, ytClock.duration) : raw
}

/** Every report re-anchors the extrapolation, so a stalled video catches up on the next poll. */
export function setYtClock(time: number, playing = ytClock.playing): void {
 ytClock.time = Number(time) || 0
 ytClock.at = performance.now()
 ytClock.playing = playing
}

export function resetYtClock(): void {
 ytClock.time = 0
 ytClock.duration = 0
 ytClock.at = performance.now()
 ytClock.playing = false
}