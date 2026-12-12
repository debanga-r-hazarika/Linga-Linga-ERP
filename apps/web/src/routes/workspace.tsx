import { categoryLabels } from "../institution";
import { ArrowRight, Building2, IdCard, UserRound } from "lucide-react";
import { Link } from "react-router";
import { useIdentity } from "../auth";
import { Avatar, PageHeader } from "../components/ui";
import { institution } from "../institution";

const introductions: Record<keyof typeof categoryLabels, string> = {
  staff:
    "Your workspace for university operations. Review your staff identity and manage your account.",
  faculty:
    "Your workspace for teaching at the university. Review your faculty identity and manage your account.",
  executive:
    "Your workspace for institutional oversight. Review your executive identity and manage your account.",
  student:
    "Your student workspace. Find your university identifier and manage your account.",
  parent:
    "Your parent workspace. Review your registered university identity and manage your account.",
};
export default function Workspace() {
  const person = useIdentity().data;
  if (!person) return null;
  return (
    <div className="page-flow">
      <PageHeader title="My Workspace" description={institution.name} />
      <section
        className="workspace-welcome"
        aria-labelledby="workspace-greeting"
      >
        <div className="welcome-copy">
          <p className="eyebrow">{categoryLabels[person.category]} workspace</p>
          <h2 id="workspace-greeting">Welcome, {person.displayName}.</h2>
          <p>{introductions[person.category]}</p>
        </div>
        <div className="welcome-mark" aria-hidden="true">
          <Building2 size={76} strokeWidth={1} />
        </div>
      </section>
      <div className="workspace-grid">
        <section
          className="panel workspace-card"
          aria-labelledby="identity-heading"
        >
          <div className="section-title">
            <IdCard size={20} aria-hidden="true" />
            <h2 id="identity-heading">Institutional identity</h2>
          </div>
          <div className="identity-line">
            <Avatar name={person.displayName} />
            <div>
              <strong>{person.displayName}</strong>
              <p>{categoryLabels[person.category]}</p>
            </div>
          </div>
          <dl className="facts">
            <div>
              <dt>Institutional identifier</dt>
              <dd>{person.institutionalReference}</dd>
            </div>
            <div>
              <dt>Institution</dt>
              <dd>{institution.name}</dd>
            </div>
          </dl>
        </section>
        <section
          className="panel workspace-card"
          aria-labelledby="account-heading"
        >
          <div className="section-title">
            <UserRound size={20} aria-hidden="true" />
            <h2 id="account-heading">Your account</h2>
          </div>
          <p>
            View your details, manage your password and active sessions, or
            change your appearance preferences.
          </p>
          <Link className="button button-secondary" to="/profile">
            Open My Profile
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      </div>
    </div>
  );
}
