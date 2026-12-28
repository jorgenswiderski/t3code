import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Input } from "../ui/input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../ui/number-field";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  snapOffHoursWeight,
  workHoursFromTimeInputs,
  workHoursToTimeInputs,
} from "./usagePacingSettings.logic";
import { WeekdayToggleGroup } from "./WeekdayToggleGroup";

export function UsagePacingSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useClientSettings();
  const workHours = workHoursToTimeInputs(settings.usagePacingWorkHours);

  const commitWorkHours = (start: string, end: string) => {
    const next = workHoursFromTimeInputs(start, end);
    if (next !== null && next !== settings.usagePacingWorkHours) {
      void updateClientSettings({ usagePacingWorkHours: next });
    }
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="usage-pacing" title={gt`Usage pacing`}>
        <SettingsRow
          {...searchableSetting("usage-pacing-show-session")}
          description={gt`Show the 5-hour window in the chat header.`}
          control={
            <Switch
              checked={settings.usagePacingShowSession}
              onCheckedChange={(checked) =>
                void updateClientSettings({ usagePacingShowSession: Boolean(checked) })
              }
              aria-label={gt`Show session window`}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("usage-pacing-show-weekly")}
          description={gt`Show the weekly all-models window in the chat header.`}
          control={
            <Switch
              checked={settings.usagePacingShowWeekly}
              onCheckedChange={(checked) =>
                void updateClientSettings({ usagePacingShowWeekly: Boolean(checked) })
              }
              aria-label={gt`Show weekly window`}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("usage-pacing-show-model-scoped")}
          description={gt`Show per-model weekly windows, such as Fable.`}
          control={
            <Switch
              checked={settings.usagePacingShowModelScoped}
              onCheckedChange={(checked) =>
                void updateClientSettings({ usagePacingShowModelScoped: Boolean(checked) })
              }
              aria-label={gt`Show model-scoped weekly windows`}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("usage-pacing-work-hours")}
          description={gt`Weekly pace counts these hours in full. An end at or before the start runs past midnight.`}
          control={
            <div className="flex items-center gap-2">
              <Input
                type="time"
                nativeInput
                className="w-32"
                aria-label={gt`Work hours start`}
                value={workHours.start}
                onChange={(event) => commitWorkHours(event.target.value, workHours.end)}
              />
              <span className="text-xs text-muted-foreground">
                <T context="between a start and end time">to</T>
              </span>
              <Input
                type="time"
                nativeInput
                className="w-32"
                aria-label={gt`Work hours end`}
                value={workHours.end}
                onChange={(event) => commitWorkHours(workHours.start, event.target.value)}
              />
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("usage-pacing-work-days")}
          description={gt`Days that count toward weekly pace. Other days do not move the pace.`}
          control={
            <WeekdayToggleGroup
              aria-label={gt`Work days`}
              value={settings.usagePacingWorkDays}
              onChange={(days) => void updateClientSettings({ usagePacingWorkDays: days })}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("usage-pacing-off-hours-weight")}
          description={gt`How much an hour outside work hours counts on a work day, from 0 to 1.`}
          control={
            <NumberField
              size="sm"
              className="w-24"
              min={0}
              max={1}
              step={0.05}
              smallStep={0.05}
              value={settings.usagePacingOffHoursWeight}
              format={{ minimumFractionDigits: 0, maximumFractionDigits: 2 }}
              onValueCommitted={(value) => {
                const weight = value === null ? null : snapOffHoursWeight(value);
                if (weight !== null)
                  void updateClientSettings({ usagePacingOffHoursWeight: weight });
              }}
            >
              <NumberFieldGroup>
                <NumberFieldInput aria-label={gt`Off-hours weight`} />
              </NumberFieldGroup>
            </NumberField>
          }
        />
        <SettingsRow
          {...searchableSetting("usage-pacing-context-ring")}
          description={gt`Shows the thread's context size and prompt-cache state as a ring next to the send button. The sidebar always shows it.`}
          resetAction={
            settings.composerContextRingEnabled !==
            DEFAULT_UNIFIED_SETTINGS.composerContextRingEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset context ring in composer to default`}
                onClick={() =>
                  void updateClientSettings({
                    composerContextRingEnabled: DEFAULT_UNIFIED_SETTINGS.composerContextRingEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.composerContextRingEnabled}
              onCheckedChange={(checked) =>
                void updateClientSettings({ composerContextRingEnabled: Boolean(checked) })
              }
              aria-label={gt`Show context ring in composer`}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
