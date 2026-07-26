/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'sans-serif'] },
      colors: {
        'xtreme-black': '#000000',
        'xtreme-green': '#9efe3c',
        'xtreme-blue': '#0000e8',
        'xtreme-dark': '#1a1a1a',
      },
    },
  },
  plugins: [],
}
