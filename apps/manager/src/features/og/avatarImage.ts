/** The slice of the Cloudflare Images binding the avatar pass uses. */
export type AvatarImages = Pick<ImagesBinding, 'input'>

/** Longest edge kept: the card draws a 140 px slot, so 2x leaves room for the cover crop. */
const AVATAR_MAX_PX = 280

/** Image bytes plus the media type they should be labelled with. */
export interface AvatarBitmap {
  readonly bytes: Uint8Array
  readonly contentType: string
}

/** Vector avatars have no raster to decode, and the Images binding doesn't resize them. */
export function isRasterAvatar(contentType: string): boolean {
  return !contentType.toLowerCase().startsWith('image/svg')
}

/** Wrap a single buffer as the one-chunk stream the binding takes as input. */
function toStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

/**
 * Re-encode a raster avatar through the Images binding, whatever its size.
 *
 * Fetched bytes are never handed to resvg as they are: decode cost isn't bounded
 * by file size (scan count, dimensions), so only the binding's output is embedded.
 * Returns `null` when there is no binding or it refuses the input, so the card
 * renders without the avatar rather than with unchecked bytes.
 */
export async function reencodeAvatar(
  images: AvatarImages | undefined,
  bytes: Uint8Array,
): Promise<AvatarBitmap | null> {
  if (!images) return null

  try {
    // PNG output is always a non-progressive, single-pass decode.
    const result = await images
      .input(toStream(bytes))
      // `scale-down` caps the longest edge without ever enlarging.
      .transform({
        width: AVATAR_MAX_PX,
        height: AVATAR_MAX_PX,
        fit: 'scale-down',
      })
      // `anim: false` keeps only the first frame of an animated source.
      .output({ format: 'image/png', anim: false })

    return {
      bytes: new Uint8Array(await new Response(result.image()).arrayBuffer()),
      contentType: result.contentType(),
    }
  } catch {
    return null
  }
}
