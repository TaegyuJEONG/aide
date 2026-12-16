// Aide's language. This version is English only: VS_LOCALE is always en-US, whatever config/settings.json says.
// Aide's start file loads this first, before other modules read VS_LOCALE; child processes (the box app, hooks) inherit it.
// The Korean texts still in the code are not shown in English mode; removing them is in the backlog.
process.env.VS_LOCALE = "en-US";
export {};
