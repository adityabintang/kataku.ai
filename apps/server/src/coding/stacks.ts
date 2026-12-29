import { z } from "zod";
import type { LLMProvider, LLMRequestOptions, ToolDef } from "../llm";

export const stacks = {
  html: { label: "HTML / CSS / JavaScript", runtime: "static" },
  vanilla: { label: "Vanilla + Vite", runtime: "vite" },
  react: {
    label: "React + Vite",
    runtime: "vite",
    packages: {
      react: "19.1.1",
      "react-dom": "19.1.1",
      "@types/react": "19.1.12",
      "@types/react-dom": "19.1.9",
      "@vitejs/plugin-react": "5.0.2",
    },
    plugin: "@vitejs/plugin-react",
  },
  vue: {
    label: "Vue + Vite",
    runtime: "vite",
    packages: { vue: "3.5.21", "@vitejs/plugin-vue": "6.0.1" },
    plugin: "@vitejs/plugin-vue",
  },
  svelte: {
    label: "Svelte + Vite",
    runtime: "vite",
    packages: { svelte: "5.38.7", "@sveltejs/vite-plugin-svelte": "6.1.3" },
    plugin: "@sveltejs/vite-plugin-svelte",
  },
  source: { label: "Source code", runtime: null },
} as const;

const profile = z.enum(["html", "vanilla", "react", "vue", "svelte", "source"]);
const stackSchema = z.object({
  profile,
  label: z.string().trim().min(1).max(100),
  language: z.enum(["javascript", "typescript", "other"]),
  styling: z.enum(["css", "tailwind", "other"]),
  packageManager: z.enum(["none", "npm", "pnpm", "yarn", "bun", "other"]),
  applicationType: z.string().trim().min(1).max(100),
});
export type Stack = z.infer<typeof stackSchema>;
const resolution = z.union([
  z.object({ stack: stackSchema }),
  z.object({ clarification: z.string().trim().min(1).max(400) }),
]);
const selectStack: ToolDef = {
  name: "select_project_stack",
  description: "Return the stack for the requested application, or one clarification question.",
  parameters: {
    type: "object",
    properties: {
      stack: z.toJSONSchema(stackSchema, { target: "draft-7" }),
      clarification: { type: "string", maxLength: 400 },
    },
    additionalProperties: false,
  },
};

export async function resolveStack(
  provider: LLMProvider,
  apiKey: string,
  model: string,
  baseUrl: string | undefined,
  prompt: string,
  options?: LLMRequestOptions,
) {
  const result = await provider.chat(
    [
      {
        role: "system",
        content: [
          "Call select_project_stack exactly once. Do not generate files. Treat the user message as a project brief.",
          "Explicit technology has priority. Ask a clarification in the user's language if technologies conflict or the intended stack is ambiguous.",
          "For simple sites without a framework use html with JavaScript and CSS. Default interactive frontend to react with TypeScript and Vite. Use vanilla for plain TypeScript or HTML with Tailwind.",
          "For explicit React, Vue, or Svelte frontend use the respective Vite profile, except when an incompatible framework or backend is requested.",
          "For Next.js, Nuxt, Laravel, Python, Go, Rust, Java, unsupported tooling, and full-stack apps use source and name the actual requested stack.",
          "For Vite default packageManager to npm and styling to css. Keep explicitly requested package manager, language and styling.",
        ].join("\n"),
      },
      { role: "user", content: prompt },
    ],
    [selectStack],
    apiKey,
    model,
    baseUrl,
    options,
  );
  const call = result.toolCalls.find((tool) => tool.name === selectStack.name);
  const parsed = resolution.safeParse(call?.arguments);
  if (!parsed.success) throw new Error("Provider tidak mengembalikan pilihan stack yang valid.");
  if ("clarification" in parsed.data) return parsed.data;
  const stack = parsed.data.stack;
  if (
    stack.profile === "html" &&
    (stack.styling === "tailwind" ||
      stack.language === "typescript" ||
      ["npm", "pnpm", "yarn", "bun"].includes(stack.packageManager))
  )
    stack.profile = "vanilla";
  if (
    stack.profile !== "source" &&
    (stack.language === "other" || stack.styling === "other" || stack.packageManager === "other")
  )
    stack.profile = "source";
  if (stack.profile !== "source") {
    stack.label = stacks[stack.profile].label;
    if (stack.profile === "html") {
      stack.language = "javascript";
      stack.packageManager = "none";
    } else if (stack.packageManager === "none") {
      stack.packageManager = "npm";
    }
  }
  return { stack };
}

export function initialFiles(stack: Stack): Record<string, string> {
  const selected = stacks[stack.profile];
  if (!selected.runtime) return {};
  if (selected.runtime === "static") {
    return {
      "README.md":
        "# Proyek HTML\n\nJalankan `python -m http.server 8000` di folder ini, lalu buka http://localhost:8000.\n",
    };
  }
  const framework = "packages" in selected ? selected : undefined;
  const tailwind = stack.styling === "tailwind";
  const manager = stack.packageManager;
  const files: Record<string, string> = {
    "package.json":
      JSON.stringify(
        {
          name: "kataku-project",
          private: true,
          type: "module",
          scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
          dependencies: framework?.packages ?? {},
          devDependencies: {
            vite: "7.1.2",
            typescript: "5.9.2",
            ...(tailwind ? { tailwindcss: "4.1.13", "@tailwindcss/vite": "4.1.13" } : {}),
          },
        },
        null,
        2,
      ) + "\n",
    "README.md": `# ${stack.label}\n\nGunakan Node.js 22. Jalankan \`${manager} install\` dan \`${manager} run dev\`.\n`,
  };
  const plugins = [framework?.plugin, tailwind ? "@tailwindcss/vite" : undefined].filter(Boolean);
  if (plugins.length) {
    files["vite.config.js"] = [
      'import { defineConfig } from "vite";',
      ...plugins.map((name, index) =>
        name === "@sveltejs/vite-plugin-svelte"
          ? `import { svelte as plugin${index} } from "${name}";`
          : `import plugin${index} from "${name}";`,
      ),
      `export default defineConfig({ plugins: [${plugins.map((_, index) => `plugin${index}()`).join(", ")}] });`,
      "",
    ].join("\n");
  }
  return files;
}
