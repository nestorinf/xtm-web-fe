/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'sans-serif'] },
      colors: {
        'xtreme-black': '#000000',
        'xtreme-green': '#a4d46c',
        'xtreme-blue': '#16348c',
        'xtreme-dark': '#1a1a1a',
      },
    },
  },
  plugins: [],
}
