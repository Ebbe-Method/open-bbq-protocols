import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const GUIDE_PATH = join(REPO_ROOT, 'docs', 'contribute-dad-guide.md');

function stripMarkdownFormatting(line: string): string {
  return line
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`[^`]+`/g, 'TOKEN')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .trim();
}

function countWords(sentence: string): number {
  const cleaned = stripMarkdownFormatting(sentence)
    .replace(/https?:\/\/\S+/g, 'URL')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function splitSentences(text: string): string[] {
  const cleaned = stripMarkdownFormatting(text);
  return cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const PRESENT_PERFECT_RE =
  /\b(?:has|have|had)\s+(?:been|done|made|sent|taken|put|written|found|shown|given|got|gotten|seen|run|set|chosen|[a-z]{3,}ed)\b/i;

const PASSIVE_INSTRUCTION_RE =
  /\b(?:should\s+be|must\s+be|will\s+be|(?:is|are|was|were|be|been)\s+(?:required|needed|removed|sent|saved|uploaded|placed|put|heated|recorded|connected|installed|opened|checked|clicked|tapped|typed|plugged|unplugged|dropped|wiped|dried|selected|charged|closed))\b/i;

const FORBIDDEN_ING_VERB_RE = /\b(?!warning\b)[a-z]{3,}ing\b/i;

describe('ASD-STE100 lint for docs/contribute-dad-guide.md', () => {
  const raw = readFileSync(GUIDE_PATH, 'utf8');
  const lines = raw.split('\n');

  it('places Safety Rules before all capture procedures and prefixes every safety item with WARNING:', () => {
    const safetyIdx = lines.findIndex((l) => l.trim() === '## Safety Rules');
    const prepareIdx = lines.findIndex((l) => l.trim() === '## Prepare Your Probe');
    const option1Idx = lines.findIndex((l) => l.trim().startsWith('## Option 1'));
    const stepsIdx = lines.findIndex((l) => l.trim().startsWith('## The Four Kitchen Test Steps'));

    expect(safetyIdx).toBeGreaterThan(-1);
    expect(prepareIdx).toBeGreaterThan(safetyIdx);
    expect(option1Idx).toBeGreaterThan(safetyIdx);
    expect(stepsIdx).toBeGreaterThan(safetyIdx);

    const safetySectionBullets: string[] = [];
    for (let i = safetyIdx + 1; i < lines.length; i++) {
      const trimmed = lines[i]!.trim();
      if (trimmed.startsWith('## ') || trimmed === '---') break;
      if (trimmed.startsWith('- ')) {
        safetySectionBullets.push(trimmed);
      }
    }

    expect(safetySectionBullets.length).toBeGreaterThanOrEqual(3);
    for (const bullet of safetySectionBullets) {
      const normalized = stripMarkdownFormatting(bullet.slice(2));
      expect(
        normalized.startsWith('WARNING:'),
        `Safety bullet must start with WARNING:: "${bullet}"`,
      ).toBe(true);
    }
  });

  it('enforces <=20 words for procedural steps, <=25 words for prose, active voice, simple tense, and no -ing verb forms', () => {
    let inCodeBlock = false;
    const proceduralSteps: Array<{ lineNo: number; text: string }> = [];
    const proseLines: Array<{ lineNo: number; text: string }> = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (line.startsWith('```')) {
        inCodeBlock = !inCodeBlock;
        continue;
      }
      if (inCodeBlock || !line || line === '---' || line.startsWith('#')) {
        continue;
      }

      const numberedMatch = line.match(/^\d+\.\s+(.*)$/);
      if (numberedMatch) {
        proceduralSteps.push({ lineNo: i + 1, text: numberedMatch[1]! });
        continue;
      }

      const bulletMatch = line.match(/^-\s+(.*)$/);
      if (bulletMatch) {
        proceduralSteps.push({ lineNo: i + 1, text: bulletMatch[1]! });
        continue;
      }

      proseLines.push({ lineNo: i + 1, text: line });
    }

    expect(proceduralSteps.length).toBeGreaterThan(20);

    for (const step of proceduralSteps) {
      const sentences = splitSentences(step.text);
      expect(
        sentences.length,
        `Line ${step.lineNo} should contain one instruction per sentence: "${step.text}"`,
      ).toBe(1);

      for (const sentence of sentences) {
        const words = countWords(sentence);
        expect(
          words,
          `Line ${step.lineNo} exceeds 20-word procedural limit (${words} words): "${step.text}"`,
        ).toBeLessThanOrEqual(20);
        expect(
          PRESENT_PERFECT_RE.test(sentence),
          `Line ${step.lineNo} uses present/past perfect tense: "${step.text}"`,
        ).toBe(false);
        expect(
          PASSIVE_INSTRUCTION_RE.test(sentence),
          `Line ${step.lineNo} uses passive voice in instruction: "${step.text}"`,
        ).toBe(false);
        expect(
          FORBIDDEN_ING_VERB_RE.test(sentence),
          `Line ${step.lineNo} uses -ing verb form: "${step.text}"`,
        ).toBe(false);
      }
    }

    for (const prose of proseLines) {
      for (const sentence of splitSentences(prose.text)) {
        const words = countWords(sentence);
        expect(
          words,
          `Line ${prose.lineNo} exceeds 25-word descriptive limit (${words} words): "${prose.text}"`,
        ).toBeLessThanOrEqual(25);
        expect(
          PRESENT_PERFECT_RE.test(sentence),
          `Line ${prose.lineNo} uses present/past perfect tense: "${prose.text}"`,
        ).toBe(false);
        expect(
          FORBIDDEN_ING_VERB_RE.test(sentence),
          `Line ${prose.lineNo} uses -ing verb form: "${prose.text}"`,
        ).toBe(false);
      }
    }
  });

  it('covers all three capture paths and is linked from README.md and CONTRIBUTING.md', () => {
    expect(raw).toContain('Chrome or Edge');
    expect(raw).toContain('bbq_scout.py');
    expect(raw).toContain('nRF Connect');
    expect(raw).toContain('https://braai.ai/contribute');

    const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
    const contributing = readFileSync(join(REPO_ROOT, 'CONTRIBUTING.md'), 'utf8');
    expect(readme).toContain('docs/contribute-dad-guide.md');
    expect(contributing).toContain('docs/contribute-dad-guide.md');
  });
});

describe('docs/contribute-agent-guide.md stays in step with the helper and the person guide', () => {
  const agentGuide = readFileSync(join(REPO_ROOT, 'docs', 'contribute-agent-guide.md'), 'utf8');
  const dadGuide = readFileSync(GUIDE_PATH, 'utf8');

  function fencedBlocks(markdown: string, lang: string): string[] {
    const blocks: string[] = [];
    const re = new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(markdown)) !== null) blocks.push(match[1]!.trim());
    return blocks;
  }

  it('gives the same one-line commands as the person guide', () => {
    expect(fencedBlocks(agentGuide, 'bash')).toEqual(fencedBlocks(dadGuide, 'bash'));
    expect(fencedBlocks(agentGuide, 'powershell')).toEqual(fencedBlocks(dadGuide, 'powershell'));
    expect(fencedBlocks(agentGuide, 'bash')).toHaveLength(1);
    expect(fencedBlocks(agentGuide, 'powershell')).toHaveLength(1);
  });

  it('only names helper flags and prompts that bbq_scout.py really has', () => {
    const scout = readFileSync(join(REPO_ROOT, 'tools', 'bbq-scout', 'bbq_scout.py'), 'utf8');
    expect(scout).toContain('"--scan-seconds"');
    for (const quoted of [
      'Press Enter to start the Bluetooth scan',
      'No Bluetooth devices appeared',
      'Direct connection did not open. Use passive broadcast mode.',
      'No data arrived in this step.',
    ]) {
      expect(agentGuide, `agent guide should quote: ${quoted}`).toContain(quoted);
      expect(scout, `bbq_scout.py no longer prints: ${quoted}`).toContain(quoted);
    }
  });

  it('states the three safety rules and is linked from README.md and CONTRIBUTING.md', () => {
    expect(agentGuide).toContain('195 °F (90 °C)');
    expect(agentGuide).toMatch(/wire plug or jack into water/);
    expect(agentGuide).toMatch(/No food, oil, or smoke/);
    expect(agentGuide).toContain('https://braai.ai/contribute');
    for (const file of ['README.md', 'CONTRIBUTING.md']) {
      expect(readFileSync(join(REPO_ROOT, file), 'utf8')).toContain('docs/contribute-agent-guide.md');
    }
  });
});
