import { Toast } from "@base-ui/react/toast";

export interface ToastData {
  readonly tone: "neutral" | "error";
}

export const toastManager = Toast.createToastManager<ToastData>();

let nextToastNumber = 1;

export function showToast(options: {
  readonly title: string;
  readonly description?: string | undefined;
  readonly tone?: ToastData["tone"];
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
  readonly id?: string;
  readonly timeout?: number;
}): string {
  const toastId = options.id ?? `toast-${nextToastNumber++}`;
  toastManager.add({
    id: toastId,
    title: options.title,
    description: options.description,
    data: { tone: options.tone ?? "neutral" },
    timeout: options.timeout ?? (options.tone === "error" ? 8000 : 5000),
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
