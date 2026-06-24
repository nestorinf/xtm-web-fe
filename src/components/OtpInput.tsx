import { useRef } from 'react'

export default function OtpInput({
  length = 6,
  value,
  onChange,
  disabled = false,
  autoFocus = false,
  boxClassName = 'theme-surface border',
}: {
  length?: number
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  autoFocus?: boolean
  boxClassName?: string
}) {
  const inputsRef = useRef<(HTMLInputElement | null)[]>([])

  const setDigit = (index: number, digit: string) => {
    const chars = value.padEnd(length, ' ').split('')
    chars[index] = digit
    onChange(chars.join('').replace(/ /g, '').slice(0, length))
  }

  const handleChange = (index: number, raw: string) => {
    const digit = raw.replace(/\D/g, '').slice(-1)
    setDigit(index, digit)
    if (digit && index < length - 1) inputsRef.current[index + 1]?.focus()
  }

  const handlePaste = (index: number, event: React.ClipboardEvent<HTMLInputElement>) => {
    const digits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, length)
    if (!digits) return
    event.preventDefault()
    onChange(digits)
    const nextIndex = Math.min(digits.length, length - 1)
    inputsRef.current[nextIndex]?.focus()
  }

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !value[index] && index > 0) {
      inputsRef.current[index - 1]?.focus()
      setDigit(index - 1, '')
    } else if (event.key === 'ArrowLeft' && index > 0) {
      inputsRef.current[index - 1]?.focus()
    } else if (event.key === 'ArrowRight' && index < length - 1) {
      inputsRef.current[index + 1]?.focus()
    }
  }

  return (
    <div className="flex items-center justify-center gap-2">
      {Array.from({ length }).map((_, index) => (
        <input
          key={index}
          ref={(el) => { inputsRef.current[index] = el }}
          type="text"
          inputMode="numeric"
          autoFocus={autoFocus && index === 0}
          disabled={disabled}
          value={value[index] || ''}
          onChange={(e) => handleChange(index, e.target.value)}
          onPaste={(e) => handlePaste(index, e)}
          onKeyDown={(e) => handleKeyDown(index, e)}
          maxLength={1}
          className={`w-11 h-12 rounded-xl text-center text-lg font-bold outline-none focus:border-xtreme-green transition-colors disabled:opacity-60 ${boxClassName}`}
        />
      ))}
    </div>
  )
}
