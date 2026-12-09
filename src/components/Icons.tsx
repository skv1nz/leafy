type IconProps = { size?: number; strokeWidth?: number }

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
})

export const IconDiscover = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="8.4" /><path d="M9.2 14.8 14.8 9.2M12 3.6v1.6M12 18.8v1.6M3.6 12h1.6M18.8 12h1.6" /></svg>
)

export const IconBack = ({ size = 18, strokeWidth = 1.8 }: IconProps) => (
 <svg {...base(size)} strokeWidth={strokeWidth}><path d="m14.6 5.4-6.2 6.6 6.2 6.6" /></svg>
)

export const IconForward = ({ size = 18, strokeWidth = 1.8 }: IconProps) => (
 <svg {...base(size)} strokeWidth={strokeWidth}><path d="m9.4 5.4 6.2 6.6-6.2 6.6" /></svg>
)

export const IconSearch = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="11" cy="11" r="6.6" /><path d="m16 16 4 4" /></svg>
)

export const IconHeart = ({ size = 20, strokeWidth = 1.6, filled = false }: IconProps & { filled?: boolean }) => (
  <svg {...base(size)} strokeWidth={strokeWidth} fill={filled ? 'currentColor' : 'none'}><path d="M12 19.6C7.6 16.4 4 13.6 4 10.1 4 7.7 5.9 5.8 8.2 5.8c1.6 0 3 .9 3.8 2.2.8-1.3 2.2-2.2 3.8-2.2 2.3 0 4.2 1.9 4.2 4.3 0 3.5-3.6 6.3-8 9.5Z" /></svg>
)

export const IconPlus = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M12 5.4v13.2M5.4 12h13.2" /></svg>
)

export const IconCheck = ({ size = 20, strokeWidth = 2 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="m5 12.6 4.4 4.4L19 7.2" /></svg>
)

export const IconQueue = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
 <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 7h10M4 12h10M4 17h6" /><path d="m15.5 12.8 4.2 2.7-4.2 2.7v-5.4Z" fill="currentColor" stroke="none" /></svg>
)

export const IconSort = ({ size = 16, strokeWidth = 1.7 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 7h11M4 12h8M4 17h5" /><path d="M17.5 6.5v11M14.7 14.8l2.8 2.8 2.8-2.8" /></svg>
)

export const IconGrip = ({ size = 16 }: IconProps) => (
 <svg {...base(size)} strokeWidth={0} fill="currentColor">
 <circle cx="9" cy="6.8" r="1.15" /><circle cx="15" cy="6.8" r="1.15" />
 <circle cx="9" cy="12" r="1.15" /><circle cx="15" cy="12" r="1.15" />
 <circle cx="9" cy="17.2" r="1.15" /><circle cx="15" cy="17.2" r="1.15" />
 </svg>
)

export const IconClock = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
 <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="8.4" /><path d="M12 7.4V12l3.2 2" /></svg>
)

export const IconPlaylist = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 7h10M4 12h10M4 17h6" /><path d="M17 10.8v8.4" /><circle cx="15" cy="18.6" r="1.9" /><path d="m17 10.8 3-1.2" /></svg>
)

export const IconMic = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><rect x="9.2" y="3.6" width="5.6" height="9.6" rx="2.8" /><path d="M6.4 11.2a5.6 5.6 0 0 0 11.2 0" /><path d="M12 16.8v3M9.4 19.8h5.2" /></svg>
)

export const IconLibrary = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M5 4.5v15M9.5 4.5v15M15 5l3.8 14.2" /></svg>
)

export const IconStats = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 19.5h16" /><path d="M7 16V11M12 16V6.5M17 16v-7" /></svg>
)

export const IconRecap = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}>
    <path d="M8 4h8v4.5a4 4 0 0 1-8 0V4Z" />
    <path d="M8 5.5H5v1.8A3.2 3.2 0 0 0 8.2 10.5M16 5.5h3v1.8a3.2 3.2 0 0 1-3.2 3.2" />
    <path d="M12 12.5V17M9 20h6" />
  </svg>
)

export const IconSliders = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 8h10M18 8h2M4 16h4M12 16h8" /><circle cx="16" cy="8" r="2" /><circle cx="10" cy="16" r="2" /></svg>
)

export const IconMoon = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M20 14.4A8.4 8.4 0 1 1 9.6 4a6.6 6.6 0 0 0 10.4 10.4Z" /></svg>
)

export const IconKeyboard = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><rect x="3" y="6.5" width="18" height="11" rx="2.4" /><path d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M8 14h8" /></svg>
)

export const IconSettings = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="12" r="3.2" /><path d="M12 3.4v2M12 18.6v2M4.9 7.8l1.7 1M17.4 15.2l1.7 1M4.9 16.2l1.7-1M17.4 8.8l1.7-1" /></svg>
)

export const IconPlay = ({ size = 22 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.4c0-.9 1-1.5 1.8-1l9 6.6c.7.5.7 1.5 0 2l-9 6.6c-.8.5-1.8 0-1.8-1V5.4Z" /></svg>
)

export const IconPause = ({ size = 22 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="5" width="3.6" height="14" rx="1.4" /><rect x="13.4" y="5" width="3.6" height="14" rx="1.4" /></svg>
)

export const IconNext = ({ size = 20 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M6 6.2c0-.8.9-1.3 1.5-.8l7 5.8c.5.4.5 1.2 0 1.6l-7 5.8c-.6.5-1.5 0-1.5-.8V6.2Z" /><rect x="16.4" y="5.4" width="2.3" height="13.2" rx="1.1" /></svg>
)

export const IconPrev = ({ size = 20 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M18 6.2c0-.8-.9-1.3-1.5-.8l-7 5.8c-.5.4-.5 1.2 0 1.6l7 5.8c.6.5 1.5 0 1.5-.8V6.2Z" /><rect x="5.3" y="5.4" width="2.3" height="13.2" rx="1.1" /></svg>
)

export const IconShuffle = ({ size = 18, strokeWidth = 1.7 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M17 4.5 20 7.5l-3 3M17 13.5l3 3-3 3" /><path d="M4 7.5h3.2c1.4 0 2.6.8 3.4 2l2.8 5c.8 1.2 2 2 3.4 2H20M4 16.5h3.2c1.4 0 2.6-.8 3.4-2l.9-1.6M20 7.5h-2.6" /></svg>
)

export const IconRepeat = ({ size = 18, strokeWidth = 1.7 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4.5 9.5A3.5 3.5 0 0 1 8 6h9M19.5 14.5A3.5 3.5 0 0 1 16 18H7" /><path d="M14.5 3.5 17.5 6l-3 2.5M9.5 20.5 6.5 18l3-2.5" /></svg>
)

export const IconVolume = ({ size = 18, strokeWidth = 1.7 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 9.5h3L11.5 6v12L7 14.5H4z" /><path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11" /></svg>
)

export const IconExpand = ({ size = 16, strokeWidth = 1.7 }: IconProps) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
  </svg>
)

export const IconDownload = ({ size = 19, strokeWidth = 1.7 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M12 4.2v10.4" /><path d="m7.6 10.4 4.4 4.4 4.4-4.4" /><path d="M5 19.4h14" /></svg>
)

export const IconThumbDown = ({ size = 18, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}>
    <path d="M14.5 3.5H9.8a2 2 0 0 0-1.9 1.4l-2.4 7.2h6.1l-1.1 4.1a2.2 2.2 0 0 0 2.1 2.8l4.2-8.2V3.5Z" />
    <path d="M14.5 10.8H19a2 2 0 0 0 2-2V5.5a2 2 0 0 0-2-2h-3" />
  </svg>
)

export const IconClose = ({ size = 18, strokeWidth = 1.8 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="m6 6 12 12M18 6 6 18" /></svg>
)

export const IconSpark = ({ size = 18, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M12 3.5 13.7 9l5.5 1.7-5.5 1.7L12 18l-1.7-5.6L4.8 10.7 10.3 9 12 3.5Z" /></svg>
)

export const IconUser = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><circle cx="12" cy="8.4" r="3.5" /><path d="M5.2 19.2c.8-3.2 3.3-5 6.8-5s6 1.8 6.8 5" /></svg>
)

export const IconTransfer = ({ size = 20, strokeWidth = 1.6 }: IconProps) => (
  <svg {...base(size)} strokeWidth={strokeWidth}><path d="M4 8h14M14 3.8 18.2 8 14 12.2M20 16H6M10 11.8 5.8 16 10 20.2" /></svg>
)
