import { describe, expect, test } from 'vitest';
import { resumeContext, resumeTools } from './chat-resume';

const contact = {
  email: 'someone@example.com',
  linkedin: 'https://example.com/in/someone',
};
const url = 'https://example.com/resume.pdf';

describe('with a resume hosted', () => {
  test('gives the model the URL and the tool', () => {
    expect(resumeContext(url, contact)).toContain(url);
    expect(resumeTools(url)).toHaveProperty('open_resume');
  });
});

describe('without a resume', () => {
  test('offers no tool and points to the contact channels', () => {
    expect(resumeTools(null)).toEqual({});
    const context = resumeContext(null, contact);
    expect(context).toContain('not available for download');
    expect(context).toContain(contact.email);
    expect(context).toContain(contact.linkedin);
    expect(context).not.toContain('.pdf');
  });
});
