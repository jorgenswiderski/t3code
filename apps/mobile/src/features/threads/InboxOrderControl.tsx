import { useGT } from "gt-react-native";

import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useThreadListShelfPreferences } from "./use-thread-list-shelf-preferences";

export function InboxOrderControl(props: { readonly variant: "standalone" | "card" }) {
  const gt = useGT();
  const { inboxSortOrder, setInboxSortOrder } = useThreadListShelfPreferences();
  const options = [
    { value: "returned", label: gt`Recently returned` },
    { value: "priority", label: gt({ context: "inbox sort order" })`Priority` },
  ] as const;
  return (
    <SegmentedControl
      size="compact"
      variant={props.variant}
      role="button"
      options={options}
      selected={inboxSortOrder}
      onSelect={setInboxSortOrder}
    />
  );
}
