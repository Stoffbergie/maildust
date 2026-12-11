import { Toast } from "@base-ui/react/toast";

export type ToastProgress =
  | { readonly kind: "indeterminate" }
  | { readonly kind: "determinate"; readonly percent: number };

export interface ToastData {
  readonly tone: "neutral" | "error";
  readonly progress?: ToastProgress | undefined;
}

export const toastManager = Toast.createToastManager<ToastData>();

let nextToastNumber = 1;

export function showToast(options: {
  readonly title: string;
  readonly description?: string | undefined;
  readonly tone?: ToastData["tone"];
  readonly progress?: ToastProgress | undefined;
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
  readonly id?: string;
  readonly timeout?: number;
  readonly onClose?: (() => void) | undefined;
}): string {
  const toastId = options.id ?? `toast-${nextToastNumber++}`;
  toastManager.add({
    id: toastId,
    title: options.title,
    description: options.description,
    data: {
      tone: options.tone ?? "neutral",
      progress: options.progress,
    },
    timeout: options.timeout ?? (options.tone === "error" ? 8000 : 5000),
    onClose: options.onClose,
    ...(options.action === undefined
      ? { actionProps: undefined }
      : {
          actionProps: {
            children: options.action.label,
            onClick: () => {
              toastManager.close(toastId);
              options.action?.run();
            },
          },
        }),
  });
  return toastId;
}

export function closeToast(id: string): void {
  toastManager.close(id);
}
