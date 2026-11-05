/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: "#2F3C7E",
          50: "#EEF0FA",
          100: "#D9DDF2",
          300: "#8A97D8",
          400: "#5767B8",
        },
        call: {
          bg: "#1B2029",
          surface: "#2B3440",
          control: "#3A4455",
          "mic-off": "#FDE2E2",
          "mic-off-fg": "#8B1A1A",
          "mic-off-side": "#5A1414",
        },
      },
      width: { splitter: "12px" },
    },
  },
  plugins: [require("daisyui")],
  daisyui: {
    themes: [
      {
        meeting: {
          primary: "#2F3C7E",
          "primary-content": "#FFFFFF",
          secondary: "#2B3440",
          "secondary-content": "#E6E9F0",
          accent: "#7C5CFC",
          neutral: "#2B3440",
          "neutral-content": "#E6E9F0",
          "base-100": "#FFFFFF",
          "base-200": "#F3F4F8",
          "base-300": "#E2E5EE",
          "base-content": "#2B3440",
          info: "#3B82F6",
          success: "#22C55E",
          warning: "#F59E0B",
          error: "#E53935",
          "--rounded-box": "1rem",
          "--rounded-btn": "9999px",
          "--rounded-badge": "9999px",
          "--btn-focus-scale": "0.97",
          "--tab-radius": "9999px",
        },
      },
    ],
    darkTheme: false,
  },
};
