"use client";

import { useRef, useState, type DragEvent } from "react";
import type { FunctionReturnType } from "convex/server";
import { api, type Id } from "@investment-sync/backend/api";
import { publicImportLimits } from "@investment-sync/backend/import-limits";
import { usePaginatedQuery, useQuery } from "convex/react";
import {
  Check,
  ChevronDown,
  FileSpreadsheet,
  LoaderCircle,
  Upload,
  X,
} from "lucide-react";
import Link from "next/link";
import { useAmountsVisibility } from "@/components/amounts";
import {
  EmptyState,
  ErrorState,
  PageHeader,
  PageShell,
  Panel,
} from "@/components/portfolio-ui";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatCount,
  formatCurrency,
  formatDate,
  formatFileSize,
  formatQuantity,
  formatUnitPrice,
  labelize,
  sourceLabel,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  duplicateImportMessage,
  getBrowserImportFileValidationError,
  importFailureMessage,
  useImportWorkflow,
} from "@/features/imports/use-import-workflow";
import { ConvexSessionGate } from "../convex-provider";
import { ConvexQueryBoundary } from "@/components/convex-query-boundary";

type FlowStep = "select" | "review" | "apply" | "done";
type ImportReview = Extract<
  FunctionReturnType<typeof api.imports.review>,
  { duplicate: false }
>;
type PreviewRow = Record<string, unknown>;

interface ImportPreview {
  importBatchId: Id<"importBatches">;
  originalFileName: string;
  sourceType?: string;
  rowCount: number;
  warnings: string[];
  rows: PreviewRow[];
  publicationAttempt: number;
}

const flowSteps: Array<{ value: FlowStep; label: string }> = [
  { value: "select", label: "Select file" },
  { value: "review", label: "Review data" },
  { value: "apply", label: "Apply" },
  { value: "done", label: "Done" },
];

const sourceGuidance = [
  {
    title: "NPS",
    format: "CSV",
    description:
      "Download the Tier I transaction statement from the NPS portal.",
  },
  {
    title: "Tickertape",
    format: "CSV",
    description:
      "Export the holdings file from either the Stocks or Mutual Funds portfolio tab.",
  },
  {
    title: "Vested / DriveWealth",
    format: "XLSX",
    description:
      "Use the P&L workbook that includes the Unrealized P&L - Summary sheet.",
  },
  {
    title: "Portfolio workbook",
    format: "XLSX",
    description:
      "Upload your investment workbook with summary and asset-specific sheets.",
  },
] as const;

export function UploadsRoute() {
  return (
    <PageShell>
      <ConvexSessionGate loading={<UploadsLoading />}>
        <ConvexQueryBoundary
          title="Imports could not be loaded"
          description="Your existing imports are unchanged. Try loading the page again."
        >
          <UploadsClient />
        </ConvexQueryBoundary>
      </ConvexSessionGate>
    </PageShell>
  );
}

function UploadsLoading() {
  return (
    <>
      <PageHeader
        title="Imports"
        description="Nothing is added to your portfolio until you apply it."
      />
      <Panel>
        <Skeleton
          className="h-56 rounded-2xl"
          aria-label="Preparing import access"
        />
      </Panel>
    </>
  );
}

export function UploadsClient() {
  const inputRef = useRef<HTMLInputElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<FlowStep>("select");
  const [fileError, setFileError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [appliedRowCount, setAppliedRowCount] = useState<number | null>(null);
  const current = useQuery(api.users.current);
  const list = usePaginatedQuery(api.imports.list, {}, { initialNumItems: 20 });
  const hasUploadPermission = current?.role === "owner";
  const workflow = useImportWorkflow(hasUploadPermission);
  const isPublishing = workflow.batch?.status === "publishing";
  const isBusy =
    workflow.isUploading ||
    workflow.isRetrying ||
    workflow.isApplying ||
    isPublishing;
  const isPreparing = workflow.isUploading || workflow.isRetrying;
  const canUpload = Boolean(
    hasUploadPermission && file && !fileError && !isBusy,
  );
  const preview = workflow.batch
    ? importPreview(workflow.batch, workflow.previewRows)
    : null;
  const visibleStep =
    workflow.batch?.status === "committed"
      ? "done"
      : isPublishing
        ? "apply"
        : step;
  const isDuplicate =
    workflow.review?.duplicate || workflow.error === duplicateImportMessage;
  const failedBatch =
    workflow.batch?.status === "failed" ? workflow.batch : null;
  const parseError =
    workflow.error ??
    importFailureMessage(
      failedBatch?.errorMessage ?? "The parser could not read this file.",
    );

  const resetFlow = () => {
    setFile(null);
    setStep("select");
    setFileError(null);
    setAppliedRowCount(null);
    setIsDragging(false);
    workflow.reset();
  };

  const chooseAnotherFile = () => {
    resetFlow();
    inputRef.current?.click();
  };

  const handleFileChange = (selectedFile: File | null) => {
    setFile(selectedFile);
    workflow.reset();
    setAppliedRowCount(null);

    if (!selectedFile) {
      setFileError(null);
      return;
    }

    const validationError = getBrowserImportFileValidationError(selectedFile);
    setFileError(validationError);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (isBusy || !hasUploadPermission) return;

    const droppedFile = event.dataTransfer.files[0];
    if (droppedFile) handleFileChange(droppedFile);
  };

  const handleUpload = async () => {
    if (!file || !hasUploadPermission || isBusy) return;
    const validationError = getBrowserImportFileValidationError(file);
    if (validationError) {
      setFileError(validationError);
      return;
    }

    setFileError(null);
    const batchId = await workflow.upload(file);
    if (batchId) {
      setFile(null);
      setStep("review");
    }
  };

  const handleApply = (
    importBatchId: Id<"importBatches">,
    publicationAttempt: number,
  ) => {
    if (
      !hasUploadPermission ||
      isBusy ||
      !workflow.review ||
      workflow.review.duplicate ||
      workflow.previewError
    )
      return;

    workflow.selectBatch(importBatchId);
    setAppliedRowCount(null);
    setStep("apply");
    void workflow
      .apply(importBatchId, publicationAttempt, workflow.review.sequence)
      .then((result) => {
        if (result?.status === "committed")
          setAppliedRowCount(preview?.rowCount ?? null);
      });
  };

  // The history sits well below the flow, so bring the flow back into view.
  const openHistoryBatch = () => {
    setFile(null);
    setFileError(null);
    setAppliedRowCount(null);
    setStep("review");
    flowRef.current?.scrollIntoView();
    flowRef.current?.focus({ preventScroll: true });
  };

  const reviewHistoryBatch = (importBatchId: Id<"importBatches">) => {
    workflow.selectBatch(importBatchId);
    openHistoryBatch();
  };

  const retryHistoryBatch = (importBatchId: Id<"importBatches">) => {
    openHistoryBatch();
    void workflow.retry(importBatchId);
  };

  return (
    <>
      <PageHeader
        title="Imports"
        description="Nothing is added to your portfolio until you apply it."
        action={
          hasUploadPermission ? (
            <Button asChild variant="outline">
              <Link href="/holdings/manual">Add manually</Link>
            </Button>
          ) : undefined
        }
      />

      <>
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.xlsx"
          hidden
          disabled={isBusy || !hasUploadPermission}
          onChange={(event) => {
            handleFileChange(event.target.files?.[0] ?? null);
            // Browsers skip the change event when the same file is chosen again.
            event.target.value = "";
          }}
        />

        {!current ? (
          <Panel>
            <Skeleton
              className="h-56 rounded-2xl"
              aria-label="Loading import permissions"
            />
          </Panel>
        ) : !hasUploadPermission ? (
          <Alert>
            <AlertTitle>Only household owners can import files</AlertTitle>
            <AlertDescription>
              You can view the import history for this household below.
            </AlertDescription>
          </Alert>
        ) : null}

        <div
          ref={flowRef}
          tabIndex={-1}
          role="group"
          aria-label="Import a file"
          className="scroll-mt-20 outline-hidden"
        >
          {hasUploadPermission ? (
            <ImportProgress currentStep={visibleStep} />
          ) : null}

          {hasUploadPermission && visibleStep === "select" ? (
            <Panel bodyClassName="space-y-4">
              <div
                className={cn(
                  "rounded-2xl border border-dashed border-border/80 px-5 py-10 text-center transition-colors duration-150 motion-reduce:transition-none",
                  isDragging && "border-foreground/50 bg-secondary/60",
                  fileError && "border-negative/50",
                )}
                onDragEnter={(event) => {
                  event.preventDefault();
                  if (!isBusy && hasUploadPermission) setIsDragging(true);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={(event) => {
                  const isMovingWithin =
                    event.relatedTarget instanceof Node &&
                    event.currentTarget.contains(event.relatedTarget);
                  if (!isMovingWithin) setIsDragging(false);
                }}
                onDrop={handleDrop}
              >
                <Upload
                  className="mx-auto size-5 text-muted-foreground"
                  aria-hidden="true"
                />
                <p className="mt-3 text-sm font-medium">
                  Drop a CSV or XLSX file here
                </p>
                <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-muted-foreground">
                  Up to {publicImportLimits.fileBytes / 1024} KiB per file,{" "}
                  {publicImportLimits.rows.toLocaleString("en-IN")} rows, and{" "}
                  {publicImportLimits.normalizedBytes / 1024} KiB after parsing.
                </p>
                <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-muted-foreground">
                  Files uploaded for review are kept for 30 days, even if you do
                  not apply the import. Import history stays after file expiry.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-4"
                  disabled={isBusy}
                  onClick={() => inputRef.current?.click()}
                >
                  Browse files
                </Button>
              </div>

              {file ? (
                <div className="flex flex-col gap-3 rounded-2xl border border-border/70 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <FileSpreadsheet
                      className="size-5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {file.name}
                      </p>
                      <p className="number mt-0.5 text-xs text-muted-foreground">
                        {formatFileSize(file.size)}
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${file.name}`}
                    disabled={isBusy}
                    onClick={() => handleFileChange(null)}
                  >
                    <X aria-hidden="true" />
                    Remove
                  </Button>
                </div>
              ) : null}

              {fileError ? (
                <p role="alert" className="text-sm font-medium text-negative">
                  {fileError}
                </p>
              ) : null}

              {workflow.error ? (
                <Alert className="border-negative/40">
                  <AlertTitle>This file could not be prepared</AlertTitle>
                  <AlertDescription>{workflow.error}</AlertDescription>
                </Alert>
              ) : null}

              <div className="flex justify-end">
                <Button
                  disabled={!canUpload}
                  onClick={() => void handleUpload()}
                >
                  {workflow.isUploading ? (
                    <LoaderCircle
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : (
                    <Upload aria-hidden="true" />
                  )}
                  {workflow.isUploading ? "Preparing review" : "Review file"}
                </Button>
              </div>
            </Panel>
          ) : null}

          {hasUploadPermission &&
          visibleStep === "review" &&
          preview &&
          workflow.batch?.status === "parsed" ? (
            isDuplicate || workflow.previewError ? (
              <Panel
                title={isDuplicate ? "Already imported" : "Review unavailable"}
              >
                <p role="alert" className="mb-4 text-sm">
                  {isDuplicate ? duplicateImportMessage : workflow.previewError}
                </p>
                <Button variant="outline" onClick={chooseAnotherFile}>
                  Choose another file
                </Button>
              </Panel>
            ) : workflow.review && !workflow.review.duplicate ? (
              <ReviewImport
                key={preview.importBatchId}
                review={workflow.review}
                preview={preview}
                onChooseAnother={chooseAnotherFile}
                onApply={() =>
                  handleApply(preview.importBatchId, preview.publicationAttempt)
                }
              />
            ) : (
              <Panel>
                <p role="status">Checking portfolio changes…</p>
              </Panel>
            )
          ) : null}

          {hasUploadPermission &&
          visibleStep === "review" &&
          (isPreparing ||
            !workflow.batch ||
            ["awaiting_upload", "uploaded", "parsing"].includes(
              workflow.batch.status,
            )) ? (
            <Panel title="Preparing review">
              <div role="status" className="flex items-center gap-3">
                <LoaderCircle
                  className="size-5 animate-spin text-muted-foreground motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <p className="text-sm text-muted-foreground">
                  You can leave this page. The file will be under Recent imports
                  when it is ready to review.
                </p>
              </div>
            </Panel>
          ) : null}

          {hasUploadPermission &&
          visibleStep === "review" &&
          !workflow.isRetrying &&
          failedBatch ? (
            <div className="space-y-3">
              <ErrorState
                title="This file could not be prepared"
                description={parseError}
                onRetry={
                  failedBatch.fileAvailable &&
                  parseError !== duplicateImportMessage
                    ? () => void workflow.retry(failedBatch.id)
                    : undefined
                }
              />
              <div className="flex justify-end">
                <Button variant="outline" onClick={chooseAnotherFile}>
                  Choose another file
                </Button>
              </div>
            </div>
          ) : null}

          {hasUploadPermission && visibleStep === "apply" && preview ? (
            <Panel
              title={workflow.error ? "Import not applied" : "Applying import"}
              description={
                workflow.error
                  ? "Your existing portfolio data has not changed."
                  : undefined
              }
            >
              {workflow.error ? (
                <div className="space-y-3">
                  <ErrorState
                    title="This import could not be applied"
                    description={
                      isDuplicate ? duplicateImportMessage : workflow.error
                    }
                  />
                  {!isDuplicate ? (
                    <Button
                      onClick={() => reviewHistoryBatch(preview.importBatchId)}
                    >
                      Review again
                    </Button>
                  ) : null}
                  <div className="flex justify-end">
                    <Button variant="outline" onClick={chooseAnotherFile}>
                      Choose another file
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  role="status"
                  className="flex items-center gap-3 rounded-2xl border border-border/70 p-5"
                >
                  <LoaderCircle
                    className="size-5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-sm font-medium">
                      Applying {formatCount(preview.rowCount, "row")}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      You can leave this page. Check Recent imports for the
                      result.
                    </p>
                  </div>
                </div>
              )}
            </Panel>
          ) : null}

          {hasUploadPermission && visibleStep === "done" && preview ? (
            <Panel>
              <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <Check
                    className="mt-0.5 size-5 shrink-0 text-positive"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-sm font-medium">
                      {sourceLabel(preview.sourceType)} import applied
                    </p>
                    <p className="mt-1 text-sm leading-6 text-muted-foreground">
                      {formatCount(appliedRowCount ?? preview.rowCount, "row")}{" "}
                      from {preview.originalFileName}.
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button variant="outline" onClick={resetFlow}>
                    Import another
                  </Button>
                  <Button asChild>
                    <Link href="/dashboard">View portfolio</Link>
                  </Button>
                </div>
              </div>
            </Panel>
          ) : null}
        </div>

        <section className="mt-8">
          <h2 className="text-[0.82rem] font-semibold">Supported exports</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Use the original export without renaming sheets or editing column
            headings.
          </p>
          <dl className="mt-3 divide-y divide-border/70 border-y border-border/70">
            {sourceGuidance.map((source) => (
              <div
                key={source.title}
                className="grid gap-1 py-3.5 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:items-baseline sm:gap-4"
              >
                <dt className="text-sm font-medium">{source.title}</dt>
                <dd className="text-sm leading-6 text-muted-foreground">
                  {source.description}
                </dd>
                <dd className="text-xs text-muted-foreground sm:text-right">
                  {source.format}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-8">
          <h2 className="text-[0.82rem] font-semibold">Recent imports</h2>

          <div className="mt-3">
            {list.status === "LoadingFirstPage" ? (
              <ImportHistorySkeleton />
            ) : list.results.length === 0 ? (
              <EmptyState
                icon={FileSpreadsheet}
                title="No imports yet"
                description={
                  hasUploadPermission
                    ? "Select a supported portfolio export to create your first import."
                    : "Imports appear here once the household owner adds a file."
                }
              />
            ) : (
              <ul className="divide-y divide-border/70 border-y border-border/70">
                {list.results.map((batch) => {
                  const batchWorkflow = historyWorkflow(
                    batch,
                    workflow.isUploading && batch.id === workflow.batchId,
                  );
                  const retention = historyRetention(batch);
                  const batchError =
                    batch.errorMessage &&
                    importFailureMessage(batch.errorMessage);
                  const canReview =
                    hasUploadPermission &&
                    !batch.committedAt &&
                    batch.rowCount > 0 &&
                    batch.status === "parsed";
                  return (
                    <li key={batch.id} className="py-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {batch.fileName}
                          </p>
                          <p className="mt-1 text-xs leading-5 text-muted-foreground">
                            {sourceLabel(batch.sourceType)} ·{" "}
                            {batch.sourceType === "manual_snapshot"
                              ? "entered"
                              : "uploaded"}{" "}
                            {formatDate(batch.createdAt)}
                            {batch.rowCount > 0 || batch.status === "parsed"
                              ? ` · ${formatCount(batch.rowCount, "row")}`
                              : ""}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {retention.label}
                            {batch.warnings.length > 0
                              ? ` · ${formatCount(batch.warnings.length, "warning")}`
                              : ""}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge variant={batchWorkflow.variant}>
                            {batchWorkflow.label}
                          </Badge>
                          {hasUploadPermission &&
                          batch.status === "failed" &&
                          batch.fileAvailable &&
                          batchError !== duplicateImportMessage ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isBusy}
                              onClick={() => retryHistoryBatch(batch.id)}
                            >
                              Retry parsing
                            </Button>
                          ) : null}
                          {canReview ? (
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Review ${batch.fileName}`}
                              disabled={isBusy}
                              onClick={() => reviewHistoryBatch(batch.id)}
                            >
                              Review
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      {batchError ? (
                        <p
                          role="alert"
                          className="mt-2 text-xs leading-5 text-negative"
                        >
                          {batchError}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {list.status === "CanLoadMore" ? (
              <Button
                className="mt-4"
                variant="outline"
                onClick={() => list.loadMore(20)}
              >
                Load more
              </Button>
            ) : null}
          </div>
        </section>
      </>
    </>
  );
}

function ImportProgress({ currentStep }: { currentStep: FlowStep }) {
  const currentIndex = flowSteps.findIndex(
    (flowStep) => flowStep.value === currentStep,
  );

  return (
    <nav aria-label="Import progress" className="mb-5">
      <ol className="grid grid-cols-4 gap-1 text-xs sm:flex sm:items-center sm:gap-x-3 sm:text-sm">
        {flowSteps.map((flowStep, index) => {
          const isComplete = index < currentIndex;
          const isCurrent = index === currentIndex;
          return (
            <li
              key={flowStep.value}
              aria-current={isCurrent ? "step" : undefined}
              className="sm:flex sm:items-center sm:gap-3"
            >
              <span
                className={cn(
                  "flex flex-col items-center gap-1.5 rounded-lg px-1 py-2 transition-colors duration-150 motion-reduce:transition-none sm:flex-row sm:gap-2 sm:px-2.5 sm:py-1",
                  isCurrent && "bg-secondary font-medium text-foreground",
                  !isCurrent && "text-muted-foreground",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-4 place-items-center rounded-full border text-[0.6rem]",
                    isComplete
                      ? "border-foreground/50 text-foreground"
                      : isCurrent
                        ? "border-foreground bg-foreground text-background"
                        : "border-border",
                  )}
                >
                  {isComplete ? <Check className="size-2.5" /> : index + 1}
                </span>
                {flowStep.label}
              </span>
              {index < flowSteps.length - 1 ? (
                <span
                  aria-hidden="true"
                  className="hidden h-px w-4 bg-border sm:block"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function HoldingChanges({ changes }: { changes: ImportReview["changes"] }) {
  const { isHidden } = useAmountsVisibility();
  const exits = changes.filter((change) => change.status === "exited").length;
  const counts = (["new", "updated", "unchanged"] as const).map(
    (status) =>
      `${changes.filter((change) => change.status === status).length} ${status}`,
  );

  if (!changes.length)
    return (
      <p className="text-sm">
        No change to current holdings. This file can still update your history.
      </p>
    );

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-medium">Current holdings</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {counts.join(" · ")}
        </p>
      </div>
      {exits > 0 && (
        <Alert className="border-warning/50">
          <AlertTitle>
            {formatCount(exits, "holding")} will be marked exited
          </AlertTitle>
          <AlertDescription>
            These positions are missing from the complete report. Their history
            stays available.
          </AlertDescription>
        </Alert>
      )}
      {changes.some((change) => change.archived) && (
        <p className="text-sm">Archived accounts will stay hidden.</p>
      )}
      <details className="mono-disclosure">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
          View all changes ({changes.length}){" "}
          <ChevronDown className="size-4" aria-hidden="true" />
        </summary>
        <ul className="divide-y border-y">
          {changes.map((change, index) => (
            <li
              key={index}
              className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
            >
              <div className="min-w-0 wrap-break-word">
                <p>{change.name}</p>
                <p className="text-xs text-muted-foreground">
                  {change.account}
                  {change.archived ? " (archived)" : ""} ·{" "}
                  {labelize(change.status)}
                </p>
              </div>
              <span className="number text-right">
                {isHidden ? (
                  "••••••"
                ) : (
                  <>
                    {change.previousValue && change.status !== "unchanged" && (
                      <span className="text-muted-foreground">
                        {formatPreviewCurrency(
                          change.previousValue,
                          change.currency,
                        )}{" "}
                        →{" "}
                      </span>
                    )}
                    {change.value === null
                      ? "Exited"
                      : formatPreviewCurrency(change.value, change.currency)}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function ReviewImport({
  review,
  preview,
  onChooseAnother,
  onApply,
}: {
  review: ImportReview;
  preview: ImportPreview;
  onChooseAnother: () => void;
  onApply: () => void;
}) {
  const { isHidden } = useAmountsVisibility();
  const [reviewedSequence, setReviewedSequence] = useState(review.sequence);
  const hasChanged = reviewedSequence !== review.sequence;
  const [showAllRows, setShowAllRows] = useState(false);
  const rows = showAllRows ? preview.rows : preview.rows.slice(0, 3);

  return (
    <Panel title="Review import" bodyClassName="space-y-5">
      <dl className="grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">File</dt>
          <dd className="mt-1 truncate text-sm font-medium">
            {preview.originalFileName}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Detected source</dt>
          <dd className="mt-1 text-sm font-medium">
            {sourceLabel(preview.sourceType)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Rows</dt>
          <dd className="number mt-1 text-sm font-medium">
            {preview.rowCount.toLocaleString("en-IN")}
          </dd>
        </div>
      </dl>

      {hasChanged && (
        <Alert className="border-warning/50">
          <AlertTitle>The portfolio changed during review</AlertTitle>
          <AlertDescription>
            Check the updated changes below before applying this file.
          </AlertDescription>
        </Alert>
      )}
      <HoldingChanges changes={review.changes} />
      {preview.warnings.length > 0 ? (
        <Alert className="border-foreground/30">
          <AlertTitle>
            {formatCount(preview.warnings.length, "import warning")}
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {preview.warnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <div>
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-sm font-medium">File rows</h3>
          <p className="number text-xs text-muted-foreground">
            {rows.length} of {preview.rowCount.toLocaleString("en-IN")}
          </p>
        </div>
        {preview.rows.length > 0 ? (
          <ul className="mt-2 divide-y divide-border/70 border-y border-border/70">
            {rows.map((row, index) => {
              const summary = summarizePreviewRow(row);
              return (
                <li
                  key={index}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 py-3 sm:grid-cols-[6rem_minmax(0,1fr)_auto]"
                >
                  <span className="col-span-2 text-xs text-muted-foreground sm:col-span-1">
                    {summary.kind}
                  </span>
                  <span className="min-w-0">
                    <span className="block wrap-break-word text-sm">
                      {summary.title}
                    </span>
                    {summary.detail ? (
                      <span className="mt-0.5 block wrap-break-word text-xs text-muted-foreground">
                        {summary.detail}
                      </span>
                    ) : null}
                  </span>
                  <span className="number text-sm font-medium">
                    {isHidden && summary.value
                      ? "••••••"
                      : (summary.value ?? "")}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            No rows available.
          </p>
        )}
        {preview.rows.length > 3 && (
          <Button
            className="mt-2"
            variant="ghost"
            size="sm"
            aria-expanded={showAllRows}
            onClick={() => setShowAllRows(!showAllRows)}
          >
            {showAllRows ? "Show fewer rows" : "View all file rows"}
          </Button>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" onClick={onChooseAnother}>
          Choose another file
        </Button>
        {hasChanged ? (
          <Button onClick={() => setReviewedSequence(review.sequence)}>
            Confirm updated review
          </Button>
        ) : (
          <Button disabled={preview.rowCount === 0} onClick={onApply}>
            Apply import
          </Button>
        )}
      </div>
    </Panel>
  );
}

function ImportHistorySkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading import history"
      className="space-y-3"
    >
      <span className="sr-only">Loading import history</span>
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index} className="space-y-2 py-2">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-3 w-72 max-w-full" />
        </div>
      ))}
    </div>
  );
}

function historyWorkflow(
  batch: {
    status: string;
    committedAt: number | null;
    processedAt: number | null;
    errorMessage: string | null;
  },
  isUploading: boolean,
) {
  if (batch.committedAt || batch.status === "committed") {
    return { label: "Applied", variant: "positive" as const };
  }
  if (batch.status === "failed" || batch.errorMessage) {
    return { label: "Needs attention", variant: "negative" as const };
  }
  if (batch.status === "publishing") {
    return { label: "Applying", variant: "secondary" as const };
  }
  if (batch.status === "parsed" || batch.processedAt) {
    return { label: "Ready to review", variant: "warning" as const };
  }
  if (batch.status === "awaiting_upload") {
    return isUploading
      ? { label: "Uploading", variant: "secondary" as const }
      : { label: "Upload not finished", variant: "outline" as const };
  }
  if (batch.status === "uploaded" || batch.status === "parsing") {
    return { label: "Preparing", variant: "secondary" as const };
  }
  return { label: "Not applied", variant: "outline" as const };
}

function historyRetention(batch: {
  status: string;
  fileAvailable: boolean;
  expiresAt: number | null;
  processedAt: number | null;
}) {
  if (batch.expiresAt === null) {
    return { label: "Entered manually · value history retained" };
  }

  if (!batch.fileAvailable) {
    return {
      label: batch.processedAt
        ? "Source file expired · portfolio data retained"
        : "Source file unavailable",
    };
  }
  return { label: `Source file kept until ${formatDate(batch.expiresAt)}` };
}

function importPreview(
  batch: {
    id: Id<"importBatches">;
    fileName: string;
    sourceType: string | null;
    rowCount: number;
    warnings: string[];
    publicationAttempt: number;
  },
  rows: PreviewRow[],
): ImportPreview {
  return {
    importBatchId: batch.id,
    originalFileName: batch.fileName,
    sourceType: batch.sourceType ?? undefined,
    rowCount: batch.rowCount,
    warnings: batch.warnings,
    rows,
    publicationAttempt: batch.publicationAttempt,
  };
}

function summarizePreviewRow(row: PreviewRow) {
  const kind = readString(row.kind);
  const currency = readString(row.currency);

  if (kind === "holding") {
    const quantity = readNumber(row.quantity);
    const accountName = readString(row.accountName);
    const assetLabel = readableValue(row.assetClass);
    const isNamedAfterAsset =
      accountName?.toLowerCase() === assetLabel?.toLowerCase();

    return {
      kind: "Holding",
      title: readString(row.instrumentName) ?? "Portfolio holding",
      detail: [
        isNamedAfterAsset ? undefined : accountName,
        assetLabel,
        quantity === undefined
          ? undefined
          : `${formatQuantity(quantity)} units`,
      ]
        .filter(Boolean)
        .join(" · "),
      value: formatPreviewCurrency(row.currentValue, currency),
    };
  }

  if (kind === "source_snapshot") {
    return {
      kind: "Complete snapshot",
      title: readString(row.accountName) ?? "Portfolio account",
      detail: [
        safeFormatDate(row.sourceDate) ?? "Upload date",
        "Complete report. Missing holdings are marked exited.",
      ].join(" · "),
      value: undefined,
    };
  }

  if (kind === "transaction") {
    return {
      kind: "Transaction",
      title: readString(row.instrumentName) ?? "Portfolio transaction",
      detail: [
        readableValue(row.type),
        safeFormatDate(row.tradeDate),
        readString(row.accountName),
      ]
        .filter(Boolean)
        .join(" · "),
      value: formatPreviewCurrency(row.amount, currency),
    };
  }

  if (kind === "valuation") {
    return {
      kind: "Valuation",
      title: "Portfolio valuation",
      detail: safeFormatDate(row.valuationDate),
      value: formatPreviewCurrency(row.currentValue, currency),
    };
  }

  return {
    kind: kind ? labelize(kind) : "Row",
    title: readString(row.instrumentName) ?? "Import row",
    detail: readString(row.accountName),
    value: undefined,
  };
}

function readString(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function readNumber(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function readableValue(value: unknown) {
  const text = readString(value);
  return text ? labelize(text) : undefined;
}

function safeFormatDate(value: unknown) {
  const date = readString(value);
  if (!date || Number.isNaN(new Date(date).getTime())) return undefined;
  return formatDate(date);
}

function formatPreviewCurrency(value: unknown, currency?: string) {
  const amount = readNumber(value);

  if (amount === undefined) return undefined;
  if (currency && currency !== "USD" && currency !== "INR")
    return `${formatQuantity(amount)} ${currency}`;

  return Number.isInteger(amount)
    ? formatCurrency(amount, currency)
    : formatUnitPrice(amount, currency);
}
