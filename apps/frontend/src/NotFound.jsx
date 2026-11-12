import { useT } from "./i18n/I18nProvider";
export const NotFound = () => {
  const t = useT();
  return (
    <div className="flex h-screen justify-center items-center">
      <p className="text-3xl"> {t("Not Found")}</p>
    </div>
  );
};
