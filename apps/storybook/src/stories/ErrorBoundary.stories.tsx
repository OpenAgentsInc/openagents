import { ErrorBoundary } from "@openagentsinc/ui-kit/dom";
import { UI_KIT_FIXTURES } from "@openagentsinc/ui-kit/fixtures";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";

function ThrowingChild({ message }: { readonly message: string }): ReactNode {
  throw new Error(message);
}

const meta: Meta<typeof ErrorBoundary> = {
  title: "Primitives/ErrorBoundary",
  component: ErrorBoundary,
};

export default meta;
type Story = StoryObj<typeof ErrorBoundary>;

export const Default: Story = {
  render: () => {
    const fixture = UI_KIT_FIXTURES["error-boundary"].default;
    return (
      <ErrorBoundary scope={fixture.scope} variant={fixture.variant}>
        <div>{fixture.healthyLabel}</div>
      </ErrorBoundary>
    );
  },
};

export const PanelError: Story = {
  render: () => {
    const fixture = UI_KIT_FIXTURES["error-boundary"].error;
    return (
      <ErrorBoundary scope={fixture.scope} variant={fixture.variant}>
        <ThrowingChild message={fixture.simulatedErrorMessage ?? "Unexpected error"} />
      </ErrorBoundary>
    );
  },
};

export const RedactedSecrets: Story = {
  render: () => {
    const fixture = UI_KIT_FIXTURES["error-boundary"].redacted;
    return (
      <ErrorBoundary scope={fixture.scope} variant={fixture.variant}>
        <ThrowingChild message={fixture.simulatedErrorMessage ?? "Redacted error"} />
      </ErrorBoundary>
    );
  },
};

export const FullReload: Story = {
  render: () => {
    const fixture = UI_KIT_FIXTURES["error-boundary"].fullReload;
    return (
      <ErrorBoundary
        scope={fixture.scope}
        variant={fixture.variant}
        showReload={fixture.showReload}
      >
        <ThrowingChild message={fixture.simulatedErrorMessage ?? "Fatal startup failure"} />
      </ErrorBoundary>
    );
  },
};
