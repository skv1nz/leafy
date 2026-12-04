const MAX_SOURCE_BYTES = 14 * 1024 * 1024
const TARGET_WIDTH = 1920
const TARGET_HEIGHT = 1080

/**
 * A wallpaper is stored with the rest of the theme, so it has to stay small. The photo is
 * centre-cropped to the shape of the window and re-encoded once; the backend never uploads it.
 */
export async function backgroundFromFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('background-type')
  if (file.size > MAX_SOURCE_BYTES) throw new Error('background-size')
  const bitmap = await createImageBitmap(file)
  const targetRatio = TARGET_WIDTH / TARGET_HEIGHT
  const sourceRatio = bitmap.width / bitmap.height
  let sourceWidth = bitmap.width
  let sourceHeight = bitmap.height
  let sourceX = 0
  let sourceY = 0
  if (sourceRatio > targetRatio) {
    sourceWidth = Math.round(bitmap.height * targetRatio)
    sourceX = Math.round((bitmap.width - sourceWidth) / 2)
  } else {
    sourceHeight = Math.round(bitmap.width / targetRatio)
    sourceY = Math.round((bitmap.height - sourceHeight) / 2)
  }
  const canvas = document.createElement('canvas')
  canvas.width = TARGET_WIDTH
  canvas.height = TARGET_HEIGHT
  const context = canvas.getContext('2d')
  if (!context) throw new Error('background-canvas')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, TARGET_WIDTH, TARGET_HEIGHT)
  bitmap.close()
  const data = canvas.toDataURL('image/jpeg', 0.82)
  if (data.length > 3_600_000) throw new Error('background-large')
  return data
}
