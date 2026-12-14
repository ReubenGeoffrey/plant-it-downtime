/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './index.html',
    './app.js',
    './observability-dashboard.js',
    './supabase-client.js',
    './firebase-client.js'
  ],
  theme: {
    extend: {
      colors: {
        yoko: {
          red: '#E60012',
          'red-dark': '#B3000E',
          'red-light': '#FF2B3C',
          black: '#0F1115',
          'black-light': '#1A1D23',
          gray: '#1E222A'
        }
      }
    }
  },
  plugins: []
};
