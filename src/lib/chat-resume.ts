// The resume parts of the chat request, following whether a resume is hosted.
import { tool } from 'ai';
import { z } from 'zod';

export function resumeContext(
  resumeUrl: string | null,
  contact: { email: string; linkedin: string },
): string {
  if (resumeUrl) return `\n\nJARED'S RESUME URL: ${resumeUrl}`;
  return `\n\nJARED'S RESUME: it is being updated and is not available for download. Never give a resume link. If asked, say so and point the visitor to LinkedIn (${contact.linkedin}) or email (${contact.email}).`;
}

function openResumeTool(resumeUrl: string) {
  return tool({
    description:
      "Open Jared's resume (CV) PDF in a new tab. Call this whenever the user asks to see his resume. CRITICAL: You MUST also output a clickable markdown link to his resume in your text response just in case their browser blocks the popup. Format it EXACTLY like this: [Click here to view resume](URL_FROM_SYSTEM_CONTEXT) — NEVER output the raw naked URL string.",
    inputSchema: z.object({}),
    execute: async () => ({ status: 'opening_resume', url: resumeUrl }),
  });
}

export function resumeTools(resumeUrl: string | null): {
  open_resume?: ReturnType<typeof openResumeTool>;
} {
  return resumeUrl ? { open_resume: openResumeTool(resumeUrl) } : {};
}
