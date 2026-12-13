<!-- ═══════════════════════════════════════════════════════════════════════
     GUSHU — crafted by Himanshu Kumar
     GitHub renders the animated SVG artwork and badges below automatically.
════════════════════════════════════════════════════════════════════════ -->

<div align="center">

<a href="https://gushu-nine.vercel.app/">
  <img src="https://capsule-render.vercel.app/api?type=waving&height=230&color=0:090914,35:17152D,70:392B68,100:0B0B13&text=GUSHU&fontColor=FFFFFF&fontSize=76&fontAlignY=40&desc=Conversations%20with%20a%20little%20more%20intention.&descAlignY=62&descSize=16&animation=fadeIn" width="100%" alt="Gushu — conversations with a little more intention" />
</a>

<br/>

<a href="https://gushu-nine.vercel.app/"><img src="https://img.shields.io/badge/✦_OPEN_GUSHU-LIVE-8B5CF6?style=for-the-badge&labelColor=11111B" alt="Open live app" /></a>
<a href="https://github.com/himanshuxjs-coder/Gushu"><img src="https://img.shields.io/badge/ SOURCE-GITHUB-FFFFFF?style=for-the-badge&logo=github&logoColor=white&labelColor=11111B" alt="GitHub repository" /></a>

<br/><br/>

**A modern, privacy-minded messaging experience.**  
Built with care, curiosity, and a lot of iteration by **Himanshu Kumar**.

<br/>

<img src="https://readme-typing-svg.demolab.com?font=JetBrains+Mono&weight=500&size=15&duration=2800&pause=900&color=A78BFA&center=true&vCenter=true&width=520&lines=Real-time+conversations.;Privacy-minded+chat+controls.;A+web+experience+with+an+Android+path.;Designed%2C+built+and+iterated+by+Himanshu." alt="Animated project highlights" />

</div>

---

<div align="center">

### ◈ THE EXPERIENCE

| ⚡ Real-time chat | 🔐 Private by design | 📱 Across screens |
|:---:|:---:|:---:|
| Messaging built around live conversation updates | PIN-protected chat controls and hidden conversations | Responsive web app with a Capacitor Android project |

</div>

## ✦ What makes Gushu different?

Gushu is an independently built messaging app focused on making everyday conversations feel fast, personal, and thoughtfully controlled. It combines familiar chat interactions with privacy features and a deliberately polished interface.

### 💬 Conversation essentials
- Real-time one-to-one conversations and live message updates.
- Typing and activity indicators, plus conversation presence features.
- Message reactions, message details, and message-management controls.
- Draft handling and local chat caching to support a smoother experience.
- Media sharing, camera capture, and voice recording components.
- Emoji picker and a message composer designed for mobile and desktop.

### 🛡️ Privacy & control
- PIN-based app and conversation-lock flows.
- Conversation hiding and a dedicated hidden-chats area.
- Private notes and chat-specific settings.
- Presence and remote-viewing indicators for supported chat states.

### 📲 Built for more than one screen
- Responsive interface for desktop and mobile browsers.
- Android application project powered by Capacitor.
- Push-notification integration points.
- Service-worker generation for the web app build.

> Feature availability can depend on configuration, permissions, and the deployed backend. This README describes the capabilities represented in the project source; it is not a guarantee that every feature is enabled in every deployment.

---

## ◈ A peek under the hood

<div align="center">

<img src="https://skillicons.dev/icons?i=react,ts,vite,tailwind,supabase,android" alt="React, TypeScript, Vite, Tailwind, Supabase and Android" />

</div>

| Layer | Technology | Role |
|---|---|---|
| UI | React 19 + TypeScript | Component-driven application interface |
| Styling | Tailwind CSS 4 | Responsive visual system |
| Build tooling | Vite 7 | Development and production builds |
| Routing & data | TanStack Router + TanStack Query | Navigation and server-state management |
| Backend | Supabase | Authentication, database and realtime services |
| Mobile | Capacitor 8 | Android application wrapper and native integrations |
| UI primitives | Radix UI + Lucide | Accessible components and icons |

---

## 🚀 Run it locally

### 1. Clone the repository

```bash
git clone https://github.com/himanshuxjs-coder/Gushu.git
cd Gushu
```

### 2. Install dependencies

```bash
npm install
```

You can also use the package manager that matches the lockfile you normally use for this project.

### 3. Configure environment variables

Create a `.env` file in the project root using `.env.example` as the template:

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=your-supabase-publishable-key

SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_PUBLISHABLE_KEY=your-supabase-publishable-key
SUPABASE_SERVICE_ROLE_KEY=your-server-only-service-role-key
```

**Security:** never commit a real service-role key or expose it in client-side variables. Keep privileged credentials server-side and configure the required Supabase tables, policies, authentication and backend functions for your deployment.

### 4. Start the development server

```bash
npm run dev
```

### 5. Create a production build

```bash
npm run build
```

The build script also generates the service-worker assets.

---

## 📱 Android project

The repository includes an Android project configured with Capacitor.

```bash
npx cap sync android
npx cap open android
```

Use Android Studio to build and run the Android application. Check `capacitor.config.ts` and your deployment configuration before distributing a build; the current Capacitor configuration includes a remote server setting.

---

## 🗺️ Project structure

```text
Gushu/
├── android/                 # Capacitor Android project
├── scripts/                 # Build helpers and service-worker generation
├── src/
│   ├── components/          # Chat, composer, privacy and UI components
│   ├── hooks/               # Presence, drafts, theme and notifications
│   ├── lib/                 # Auth, messages, profiles and backend logic
│   ├── routes/              # Application and authenticated routes
│   └── styles.css           # Global styles
├── .env.example             # Environment variable template
├── capacitor.config.ts     # Capacitor configuration
└── package.json
```

---

## 🔒 Configuration checklist

Before deploying your own instance:

- [ ] Add the correct Supabase project URL and publishable key.
- [ ] Configure database schema, Row Level Security policies and required functions.
- [ ] Add privileged server credentials only to secure server-side environment variables.
- [ ] Configure authentication redirect URLs and production origins.
- [ ] Verify push-notification credentials and platform permissions if using push.
- [ ] Test chat privacy, access control and realtime behavior with separate test accounts.
- [ ] Review the Capacitor server configuration before creating a distributable Android build.

---

## 🌌 The maker

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=rect&height=2&color=0:8B5CF6,50:A78BFA,100:22D3EE" width="70%" alt="" />

### HIMANSHU KUMAR

**Independent Developer · Creator of Gushu**

I built Gushu by experimenting, shipping, finding rough edges, and refining the experience one iteration at a time. It is an ongoing project — not a finished product pretending to be perfect.

<a href="https://github.com/himanshuxjs-coder"><img src="https://img.shields.io/badge/GitHub-himanshuxjs--coder-181717?style=for-the-badge&logo=github" alt="Himanshu on GitHub" /></a>
<a href="https://github.com/himanshuxjs-coder/Gushu"><img src="https://img.shields.io/badge/Explore_the_code-Gushu-8B5CF6?style=for-the-badge&logo=github" alt="Explore Gushu source" /></a>

<br/><br/>

*Made with persistence, curiosity, and countless commits.*

</div>

---

<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&height=120&section=footer&color=0:392B68,50:17152D,100:090914" width="100%" alt="" />

**GUSHU** · A project by Himanshu Kumar

</div>
