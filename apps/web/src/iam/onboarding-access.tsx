import { useState } from "react";
import type { IdentityCategory } from "@great/shared";
import { categoryLabels } from "./api";

export type OnboardingProfile = {
  id: string;
  name: string;
  self: boolean;
  institutional: boolean;
  targetCategories: IdentityCategory[];
};

export function OnboardingAccess({
  profiles,
  change,
  initialProfile = "",
  initialScope = "",
}: {
  profiles: OnboardingProfile[];
  initialProfile?: string;
  initialScope?: string;
  change?: (profileId: string, scope: string) => void;
}) {
  const [initialType, initialTargets] = initialScope.split(":");
  const [profileId, setProfileId] = useState(initialProfile);
  const [scope, setScope] = useState(initialType ?? "");
  const [targets, setTargets] = useState<IdentityCategory[]>(
    (initialTargets?.split(",") ?? []).filter(
      (category): category is IdentityCategory =>
        Object.hasOwn(categoryLabels, category),
    ),
  );
  const profile = profiles.find((item) => item.id === profileId);
  const scopeValue =
    scope === "institution" && targets.length
      ? scope + ":" + targets.join(",")
      : scope;
  function update(nextScope: string, nextTargets: IdentityCategory[]) {
    setScope(nextScope);
    setTargets(nextTargets);
    change?.(
      profileId,
      nextScope === "institution" && nextTargets.length
        ? nextScope + ":" + nextTargets.join(",")
        : nextScope,
    );
  }
  if (!profiles.length) return null;
  return (
    <div className="form-stack">
      <label className="field">
        Additional access profile
        <select
          value={profileId}
          name="accessProfileId"
          onChange={(event) => {
            const selected = profiles.find(
              (item) => item.id === event.target.value,
            );
            const type = selected?.self
              ? "self"
              : selected?.institutional
                ? "institution"
                : "";
            setProfileId(selected?.id ?? "");
            setScope(type);
            setTargets([]);
            change?.(selected?.id ?? "", type);
          }}
        >
          <option value="">Default Access only</option>
          {profiles
            .filter((item) => item.self || item.institutional)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
        </select>
      </label>
      {profile && (
        <>
          <label className="field">
            Additional access scope
            <select
              value={scope}
              onChange={(event) => update(event.target.value, [])}
            >
              {profile.self && <option value="self">Self</option>}
              {profile.institutional && (
                <option value="institution">Institution</option>
              )}
            </select>
          </label>
          {scope === "institution" && profile.targetCategories.length > 0 && (
            <fieldset className="field">
              <legend>IAM target categories</legend>
              {profile.targetCategories.map((category) => (
                <label key={category} className="access-choice">
                  <input
                    type="checkbox"
                    checked={targets.includes(category)}
                    onChange={(event) =>
                      update(
                        scope,
                        event.target.checked
                          ? [...targets, category]
                          : targets.filter((item) => item !== category),
                      )
                    }
                  />
                  {categoryLabels[category]}
                </label>
              ))}
            </fieldset>
          )}
          <input type="hidden" name="accessScope" value={scopeValue} />
        </>
      )}
    </div>
  );
}
