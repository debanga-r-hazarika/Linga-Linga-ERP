import { institution } from "../institution";
export function Brand() {
  return (
    <div className="brand-lockup">
      <img src={institution.logo} alt="" width="36" height="36" />
      <div>
        <strong>{institution.name}</strong>
        <span>THE GREAT ERP</span>
      </div>
    </div>
  );
}
