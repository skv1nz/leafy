import { useEffect, useRef } from 'react'
import { engine } from '../audio/engine'
import { ytClock, ytPosition } from '../lib/ytClock'
import { useStore } from '../state/store'

/**
 * The tray popup is a separate BrowserWindow with no audio of its own. This invisible bridge
 * publishes the one true player state to it and turns its buttons back into store actions.
 */
export function TrayBridge() {
  const { current, playing, duration, youtubeVideo, togglePlay, next, prev } = useStore()
  const youtubeRef = useRef(youtubeVideo)
  youtubeRef.current = youtubeVideo
  const currentRef = useRef(current)
  const durationRef = useRef(duration)
  currentRef.current = current
  durationRef.current = duration

  useEffect(() => {
    const bridge = window.leefy
    if (!bridge || !bridge.trayState) return
    const track = currentRef.current
    const total = youtubeRef.current
      ? ytClock.duration || Number(durationRef.current) || Number(track && track.duration) || 0
      : Number(durationRef.current) || Number(track && track.duration) || engine.getDuration() || 0
    bridge.trayState({
      id: track ? track.id : '',
      title: track ? track.title : '',
      artist: track ? track.artist : '',
      album: track ? track.album : '',
      source: track ? track.source : '',
      artworkUrl: track ? track.artworkUrl : '',
      playing,
      position: youtubeRef.current ? ytPosition() : engine.position(),
      duration: total,
    })
  }, [current?.id, playing, duration, youtubeVideo])

  useEffect(() => {
    const bridge = window.leefy
    if (!bridge || !bridge.trayProgress) return
    const timer = window.setInterval(() => {
      const track = currentRef.current
      if (!track) return
      const youtube = youtubeRef.current
      bridge.trayProgress?.({
        position: youtube ? ytPosition() : engine.position(),
        duration: youtube
          ? ytClock.duration || Number(durationRef.current) || Number(track.duration) || 0
          : Number(durationRef.current) || engine.getDuration() || Number(track.duration) || 0,
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const bridge = window.leefy
    if (!bridge || !bridge.onTrayCommand) return
    return bridge.onTrayCommand((command) => {
      if (command === 'toggle') togglePlay()
      else if (command === 'next') next()
      else if (command === 'prev') prev()
    })
  }, [togglePlay, next, prev])

  return null
}
