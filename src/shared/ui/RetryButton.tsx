import { t } from "../../i18n";
import "./fields.css";

interface RetryButtonProps {
  onRetry(): void;
  disabled?: boolean;
}

export function RetryButton({ onRetry, disabled = false }: RetryButtonProps) {
  return (
    <button type="button" className="ui-field ui-retry-button" aria-disabled={disabled || undefined}
      onClick={disabled ? undefined : onRetry}>{t("retry")}</button>
  );
}
