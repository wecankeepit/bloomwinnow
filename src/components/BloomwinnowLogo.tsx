export function BloomwinnowLogo({ size = 'large' }: { size?: 'large' | 'small' }) {
  const fontSize = size === 'large' ? '1.125rem' : '0.65rem'
  const padding = size === 'large' ? '0.25rem 0.5rem' : '0.125rem 0.25rem'
  return (
    <span
      className="inline-flex items-center rounded-[2px] font-typewriter font-bold"
      style={{ backgroundColor: '#000', fontSize, padding, lineHeight: 1.2 }}
    >
      <span style={{ color: '#ffe119' }}>bloom</span>
      <span style={{ color: '#3cb44b' }}>win</span>
      <span style={{ color: '#fabed4' }}>now</span>
    </span>
  )
}
