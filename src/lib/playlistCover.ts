const MAX_FILE = 12 * 1024 * 1024
const MAX_GIF = 1.2 * 1024 * 1024
const MAX_SIDE = 720

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('read'))
    reader.readAsDataURL(file)
  })
}

/**
 * A cover lives in localStorage with the rest of the library, so it has to stay small.
 * Pictures are squared and re-encoded; GIFs keep their animation when they fit the budget.
 */
export async function playlistCoverFromFile(file: File): Promise<string> {
  if (!/^image\/(?:png|jpe?g|webp|gif)$/i.test(file.type)) throw new Error('format')
  if (file.size > MAX_FILE) throw new Error('large')
  if (file.type === 'image/gif') {
    if (file.size > MAX_GIF) throw new Error('gif')
    return readAsDataUrl(file)
  }
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const side = Math.min(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = side
    canvas.height = side
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas')
    context.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, side, side)
    const webp = canvas.toDataURL('image/webp', 0.86)
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.86)
  } finally {
    bitmap.close()
  }
}
