import { z } from 'zod';
import { ArtifactKeySchema, ReasonSchema } from './api';
import type { ArtifactRef } from './links';

/**
 * Phase 4 V&V: test runs record the outcome of executing test cases, each result
 * pinned to the exact artifact version that was executed.
 */
export const TEST_RESULTS = ['Pass', 'Fail', 'Blocked', 'Not Run'] as const;
export const TestResultSchema = z.enum(TEST_RESULTS);
export type TestResult = z.infer<typeof TestResultSchema>;

export const CiInfoSchema = z
  .object({
    provider: z.string().trim().max(60).optional(),
    buildUrl: z.string().url().max(2000).optional(),
    buildId: z.string().trim().max(200).optional(),
    commitSha: z.string().trim().max(100).optional(),
    branch: z.string().trim().max(300).optional(),
  })
  .strict();
export type CiInfo = z.infer<typeof CiInfoSchema>;

export const CreateTestRunSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(5000).optional(),
    /** Planned scope: test cases by key. */
    testCases: z.array(ArtifactKeySchema).max(5000).optional(),
    /** Planned scope: every item of the test-case type(s) in this document. */
    documentId: z.string().uuid().optional(),
    baselineId: z.string().uuid().optional(),
    /** Phase 4 variants: the product variant this run verifies. */
    variantId: z.string().uuid().optional(),
    ci: CiInfoSchema.optional(),
  })
  .strict();
export type CreateTestRunInput = z.infer<typeof CreateTestRunSchema>;

export const RecordResultsSchema = z
  .object({
    results: z
      .array(
        z
          .object({
            testCase: ArtifactKeySchema,
            result: TestResultSchema,
            notes: z.string().max(10_000).optional(),
            durationMs: z.number().int().min(0).optional(),
            externalRef: z.string().max(500).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5000),
  })
  .strict();
export type RecordResultsInput = z.infer<typeof RecordResultsSchema>;

export const CloseTestRunSchema = z.object({ reason: ReasonSchema.optional() }).strict();

export interface TestTotals {
  total: number;
  pass: number;
  fail: number;
  blocked: number;
  notRun: number;
}

export interface TestRunView {
  id: string;
  number: number;
  name: string;
  description: string | null;
  status: 'open' | 'closed';
  source: 'manual' | 'ci';
  ci: CiInfo | null;
  baselineId: string | null;
  variantId: string | null;
  createdAt: string;
  createdBy: { id: string; username: string };
  closedAt: string | null;
  totals: TestTotals;
}

export interface TestRunResultView {
  id: string;
  result: TestResult;
  notes: string | null;
  durationMs: number | null;
  externalRef: string | null;
  /** The test case version that was executed. */
  testedVersionNumber: number;
  recordedAt: string;
  recordedBy: { id: string; username: string };
}

export interface TestRunCaseView {
  testCase: ArtifactRef;
  planned: boolean;
  /** Latest result in this run, or null when not executed yet ("Not Run"). */
  latest: TestRunResultView | null;
  /** The test case changed after it was executed: the result may no longer apply. */
  stale: boolean;
  history: TestRunResultView[];
}

export interface TestRunDetailView extends TestRunView {
  cases: TestRunCaseView[];
}

export interface VerificationEntry {
  run: { id: string; number: number; name: string; status: 'open' | 'closed' };
  result: TestRunResultView;
  stale: boolean;
}

/** Verification evidence for one item: its own results, and those of the test cases linked to it. */
export interface ArtifactVerificationView {
  artifact: ArtifactRef;
  /** Results recorded directly against this item (it is itself a test case). */
  results: VerificationEntry[];
  /** Linked items (either direction) and their latest result. */
  linkedTests: { testCase: ArtifactRef; linkType: string; latest: VerificationEntry | null }[];
  rollup: 'Pass' | 'Fail' | 'Not Run' | 'No tests';
}

export interface JUnitImportView {
  run: TestRunView;
  recorded: { testCase: string; result: TestResult; tests: number }[];
  unmatched: { name: string; classname: string | null; reason: string }[];
}

/** A key like SYS-0042 anywhere in a string (commit messages, JUnit test names). */
export const ARTIFACT_KEY_IN_TEXT = /\b([A-Z][A-Z0-9]{0,7}-\d{4,})\b/g;

export function keysInText(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...new Set([...text.matchAll(ARTIFACT_KEY_IN_TEXT)].map((m) => m[1]!))];
}

/** Several executions of the same item in one upload: any Fail wins, then Blocked, then Not Run. */
export function combineResults(results: TestResult[]): TestResult {
  if (results.includes('Fail')) return 'Fail';
  if (results.includes('Blocked')) return 'Blocked';
  if (results.length === 0 || results.every((r) => r === 'Not Run')) return 'Not Run';
  if (results.includes('Not Run')) return 'Not Run';
  return 'Pass';
}

/** Roll-up across test cases: one Fail fails the item; anything unexecuted keeps it Not Run. */
export function rollupResults(results: (TestResult | null)[]): 'Pass' | 'Fail' | 'Not Run' | 'No tests' {
  if (results.length === 0) return 'No tests';
  if (results.includes('Fail')) return 'Fail';
  if (results.some((r) => r === null || r === 'Not Run' || r === 'Blocked')) return 'Not Run';
  return 'Pass';
}
