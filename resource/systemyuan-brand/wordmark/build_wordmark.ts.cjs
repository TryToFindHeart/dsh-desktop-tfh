// Compose the new BrandWordmark.tsx (path-glyph based, no <text>).
const fs = require('fs')
const path = require('path')

const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'wordmark_glyphs.json'), 'utf8'))
const upem = j.upem
const S = 18 / upem            // em = 18px in a 24-tall viewBox
const minY = Math.min(...j.glyphs.map(g => g.bbox[1]))
const maxY = Math.max(...j.glyphs.map(g => g.bbox[3]))
const inkH = (maxY - minY) * S
const top = (24 - inkH) / 2
const TRACK = 0.3

const items = []
let x = 0
for (const g of j.glyphs) {
  items.push({ d: g.d, x })
  x += g.advance * S + TRACK
}
const textW = Number((x - TRACK).toFixed(2))
const MARK_W = 24
const GAP = 8
const totalW = Number((MARK_W + GAP + textW).toFixed(2))

// flip y: unit y up -> svg y down: y' = top + (maxY - uy) * S
// => transform="translate(tx ty) scale(S -S)"
const ty = top + maxY * S

const f = (v) => String(Number(v.toFixed(10)))

const glyphEls = items.map((it, i) =>
  `      <path d="${it.d}" transform="translate(${f(it.x)} ${f(ty)}) scale(${f(S)} ${f(-S)})" fill="currentColor"/>`
).join('\n')

const content = `import type { IconProps } from './icons/props.ts'
import { FISH_LOGO_PATH, FISH_LOGO_VIEWBOX } from './FishLogo.tsx'

/** Display options for the official brand wordmark. */
export interface BrandWordmarkProps extends IconProps {
  /** Whether to include the leading mark; defaults to true. */
  includeMark?: boolean | undefined
}

/** Width of the wordmark artboard in user units (matches the 24-unit height). */
const WORDMARK_WIDTH = ${textW}
/** Total width when the leading 24-unit mark and its 8-unit gap are included. */
const WORDMARK_WIDTH_WITH_MARK = ${totalW}
/** Width of the leading mark block, including the gap to the lettering. */
const MARK_BLOCK = ${MARK_W + GAP}

/**
 * Render the full brand wordmark.
 * @param props.size - height in px (default 24; width follows the selected artwork).
 * @param props.className - extra class for layout placement.
 * @param props.includeMark - whether to include the leading mark.
 * @returns the wordmark svg (aria-hidden decorative brand art).
 */
export function BrandWordmark({ size = 24, className, includeMark = true }: BrandWordmarkProps) {
  const width = includeMark ? WORDMARK_WIDTH_WITH_MARK : WORDMARK_WIDTH
  return (
    <svg
      width={(size * width) / 24}
      height={size}
      className={className}
      viewBox={includeMark ? \`0 0 \${WORDMARK_WIDTH_WITH_MARK} 24\` : \`0 0 \${WORDMARK_WIDTH} 24\`}
      fill="none"
      aria-hidden="true"
    >
      {includeMark && (
        <svg x={0} y={0} width={24} height={24} viewBox={\`\${FISH_LOGO_VIEWBOX.minX} \${FISH_LOGO_VIEWBOX.minY} \${FISH_LOGO_VIEWBOX.width} \${FISH_LOGO_VIEWBOX.height}\`}>
          <path d={FISH_LOGO_PATH} fill="currentColor" />
        </svg>
      )}
      <g transform={includeMark ? \`translate(\${MARK_BLOCK} 0)\` : undefined}>
${glyphEls.replaceAll('      <path', '        <path')}
      </g>
    </svg>
  )
}
`

const target = 'C:\\Users\\29294\\Desktop\\project\\myProject\\dsh-desktop-tfh\\deepseek-harness\\packages\\client\\ui-primitives\\src\\client\\BrandWordmark.tsx'
fs.writeFileSync(target, content, 'utf8')
console.log('written', target, content.length, 'textW', textW, 'total', totalW)
