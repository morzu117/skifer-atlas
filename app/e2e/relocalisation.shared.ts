import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { isolatedDemo, python } from "./isolation";

// ADR 0097 (issue #283, option 2) : dans une déclinaison en surcharge, remplacer une source par
// une source dont seuls la plateforme, la table et le propriétaire diffèrent (le libellé est
// indifférent) est une relocalisation. Elle suit la validation légère des déclinaisons, sans
// avertissement hors points, et se signale par « Relocalisation : plateforme et table de
// l’entité », sur un ton informatif (style guide). Tout autre changement de la source reste hors
// des points déclarés.
//
// Le cas de la recette du 10 décembre : nordis-es passe en surcharge de Revenu net v4 (n03, point
// déclaré, à la TVA espagnole) et lit ses sources sur Fabric, en deux parties. Valeurs fictives.
//
// Oracles : l'ADR 0097, le brief §4.1, le style guide (mention de la relocalisation) et l'issue.

type Run = (args: { page: Page; request: APIRequestContext }) => Promise<void>;
export type Scenario = [string, Run];

export const RELOCATION = "Relocalisation : plateforme et table de l’entité";
export const UNDECLARED = "Hors points déclarés : la validation canonique s'appliquera";
/** Tables de nordis-es sur Fabric, en deux parties (issue #283). */
export const FABRIC_TABLES = { n01: "finance.fact_facturation", n06: "finance.dim_date" } as const;

export const props = (page: Page) => page.getByRole("complementary", { name: "Propriétés" });
export const bottom = (page: Page) => page.getByRole("region", { name: "Validation du document" });
export const canvasNode = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);

type Rewrite = {
  /** Sources remplacées dans la déclinaison, relocalisées sur Fabric. */
  relocate?: ("n01" | "n06")[];
  /** Type donné à la colonne `avoirs` de n01 relocalisée : un vrai changement de logique. */
  avoirs?: string;
};

/** Retouche du clone avant publication : Fabric autorisé, et nordis-es en surcharge de Revenu
 * net v4 qui remplace n03 (point déclaré, TVA à 21 %) et, au besoin, relocalise n01 et n06 sur
 * Fabric (plateforme, table en deux parties, propriétaire sofia.r ; le reste copié du canonique). */
export function rewriteEs({ relocate = [], avoirs }: Rewrite = {}) {
  return (work: string) => {
    python(`import copy,json,sys,yaml
from pathlib import Path
root=Path(sys.argv[1]); options=json.loads(sys.argv[2])
g=root/'governance.yaml'; d=yaml.safe_load(g.read_text(encoding='utf-8'))
if 'fabric' not in d['allowed_platforms']: d['allowed_platforms'].append('fabric')
g.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')
kpi=yaml.safe_load((root/'kpis/revenu-net.yaml').read_text(encoding='utf-8'))
nodes={n['id']:n for n in kpi['graph']['nodes']}
v=root/'variants/revenu-net/nordis-es.yaml'; d=yaml.safe_load(v.read_text(encoding='utf-8'))
for key in ('graph','concepts'): d.pop(key,None)
d['mode']='override'
d['variant_of']={'id':'revenu-net','version':4}
d['justification']="L'Espagne applique la TVA à 21 % et lit ses données sur Fabric."
overrides=[]
for node in options['relocate']:
    replaced=copy.deepcopy(nodes[node])
    replaced['platform']='fabric'; replaced['table']=options['tables'][node]; replaced['owner']='sofia.r'
    if node=='n01' and options.get('avoirs'):
        for column in replaced['columns']:
            if column['name']=='avoirs': column['type']=options['avoirs']
    overrides.append({'node':node,'justification':'Données espagnoles lues sur Fabric.','replace':replaced})
overrides.append({'node':'n03','justification':'TVA espagnole à 21 %.','replace':{
    'id':'n03','type':'compute','label':'déduction des taxes','inputs':['n02'],
    'column':'montant_ht','expr':'montant_ttc / 1.21 - avoirs','column_type':'decimal'}})
d['overrides']=overrides
v.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify({ relocate, avoirs, tables: FABRIC_TABLES }));
  };
}

/** Groupe Nordis isolé sur le serveur principal (données locales), nordis-es réécrite. */
export function demoWithEs(request: APIRequestContext, rewrite: Rewrite = {}) {
  return isolatedDemo(request, API, rewriteEs(rewrite));
}

/** Ouvre l'éditeur de la déclinaison nordis-es (nouvelle version, en surcharge). */
export async function openEsEditor(page: Page, root: string) {
  await page.goto(`${root}/editeur?from=revenu-net--nordis-es`);
  await expect(page.getByRole("heading", { level: 1, name: /nordis-es : v2 · brouillon/ })).toBeVisible();
  await expect(bottom(page).getByText("Schéma valide")).toBeVisible();
}

/** Sélectionne la source `id` sur le canevas, clique « Remplacer ce nœud » et, dans le
 * formulaire, la relocalise : plateforme fabric, table en deux parties, propriétaire sofia.r. */
export async function relocate(page: Page, id: "n01" | "n06") {
  await canvasNode(page, id).click();
  await expect(props(page).getByRole("heading", { name: "Source" })).toBeVisible();
  await props(page).getByRole("button", { name: "Remplacer ce nœud" }).click();
  await expect(props(page).getByRole("button", { name: "Retirer la surcharge" })).toBeVisible();
  await props(page).getByLabel(/^Plateforme/).selectOption("fabric");
  await props(page).getByLabel(/^Table/).fill(FABRIC_TABLES[id]);
  await props(page).getByLabel(/^Propriétaire/).fill("sofia.r");
  await props(page).getByLabel(/Justification de la surcharge/).fill("Données espagnoles lues sur Fabric.");
}

/** S-0097-01 : les gestes du formulaire de l'éditeur, sous Chromium et sous WebKit. */
export function editorScenarios(): Scenario[] {
  return [[
    "[S-0097-01] Éditeur, nordis-es en surcharge : n01 relocalisée (plateforme, table, propriétaire, libellé) est signalée « Relocalisation » sans avertissement hors points ; une colonne changée la remet hors points, champs nommés",
    async ({ page, request }) => {
      const ws = await demoWithEs(request);
      await openEsEditor(page, ws.root);

      // Le remplacement brut : n01 n'est pas un point de variation déclaré.
      await canvasNode(page, "n01").click();
      await expect(props(page).getByLabel(/^Table/)).not.toBeEditable();
      await props(page).getByRole("button", { name: "Remplacer ce nœud" }).click();
      await expect(canvasNode(page, "n01")).toContainText("Surcharge");

      // Plateforme, table, propriétaire et libellé de l'entité : une relocalisation.
      await props(page).getByLabel(/^Plateforme/).selectOption("fabric");
      await props(page).getByLabel(/^Table/).fill(FABRIC_TABLES.n01);
      await props(page).getByLabel(/^Propriétaire/).fill("sofia.r");
      await props(page).getByLabel("Libellé", { exact: true }).fill("Facturas");
      await props(page).getByLabel(/Justification de la surcharge/).fill("Données espagnoles lues sur Fabric.");
      const info = props(page).getByRole("status").filter({ hasText: RELOCATION });
      await expect(info).toBeVisible();
      await expect(info).toContainText("Cette source suit la validation légère des déclinaisons.");
      await expect(props(page).getByText(UNDECLARED)).toHaveCount(0);
      await expect(props(page).getByRole("alert")).toHaveCount(0);
      await expect(props(page).getByText(/validation canonique/)).toHaveCount(0);
      // Le panneau de validation ne porte plus l'avertissement hors points de n01.
      await expect(bottom(page).getByText(/n'est pas un point de variation déclaré/)).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);

      // Une colonne change de type : la logique diffère, retour hors des points déclarés.
      await props(page).getByLabel("Type de la colonne 8").selectOption("double");
      await expect(props(page).getByRole("alert").filter({ hasText: UNDECLARED })).toBeVisible();
      await expect(props(page).getByText(RELOCATION)).toHaveCount(0);
      const warning = bottom(page).getByRole("listitem").filter({ hasText: "n01 n'est pas un point de variation déclaré" });
      await expect(warning).toHaveCount(1);
      await expect(warning).toContainText("AVERT.");
      await expect(warning).toContainText("la validation de niveau canonique s'applique.");
      await expect(warning).toContainText("Champs différents du canonique : colonnes.");

      // La colonne rétablie, la relocalisation revient.
      await props(page).getByLabel("Type de la colonne 8").selectOption("decimal");
      await expect(props(page).getByRole("status").filter({ hasText: RELOCATION })).toBeVisible();
      await expect(props(page).getByText(UNDECLARED)).toHaveCount(0);
      await expect(bottom(page).getByText(/n'est pas un point de variation déclaré/)).toHaveCount(0);
      expect(await seriousViolations(page)).toEqual([]);
    },
  ]];
}
