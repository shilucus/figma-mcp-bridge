import { safeReadVariantProperties } from "../document/serializeNode";
import { findNodeByIdAsync } from "../figma/lookup";
import type { OperationInput } from "../registry";

const DEFAULT_LIMIT = 200;

type ComponentSummary = {
  id: string;
  name: string;
  key: string | null;
  pageId: string;
  pageName: string;
  componentSetId: string | null;
  variantProperties: Record<string, string> | null;
  variantPropertiesError?: string;
};

type ComponentSetSummary = {
  id: string;
  name: string;
  key: string | null;
  pageId: string;
  pageName: string;
};

const collectComponentNodes = (page: PageNode): Array<ComponentNode | ComponentSetNode> => {
  if (typeof page.findAllWithCriteria === "function") {
    return page.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] });
  }
  const found: Array<ComponentNode | ComponentSetNode> = [];
  const walk = (node: SceneNode | PageNode) => {
    if (node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
      found.push(node);
    }
    if ("children" in node) {
      for (const child of node.children) walk(child);
    }
  };
  walk(page);
  return found;
};

/**
 * Lists local COMPONENT and COMPONENT_SET definitions across all pages (or one
 * specified `pageId`), safe under `documentAccess: "dynamic-page"`.
 */
export const getLocalComponents = async ({ params }: OperationInput<"get_local_components">) => {
  const query = params.query ? params.query.toLowerCase() : "";
  const limit = params.limit ?? DEFAULT_LIMIT;
  const includeComponentSets = params.includeComponentSets !== false;

  let pages: PageNode[];
  if (params.pageId !== undefined) {
    const found = await findNodeByIdAsync(params.pageId);
    if (!found) {
      throw new Error(`Page not found: ${params.pageId}`);
    }
    if (found.type !== "PAGE") {
      throw new Error(`Node ${params.pageId} is a ${found.type}, not a PAGE`);
    }
    pages = [found];
  } else {
    pages = [...figma.root.children];
  }

  const components: ComponentSummary[] = [];
  const componentSets: ComponentSetSummary[] = [];
  let truncated = false;
  let pagesScanned = 0;

  const bothCapsReached = () =>
    components.length >= limit && (!includeComponentSets || componentSets.length >= limit);

  for (const page of pages) {
    // Only skip loading remaining pages once caps are reached AND an extra match was already seen.
    if (truncated && bothCapsReached()) {
      break;
    }
    if (typeof page.loadAsync === "function") {
      await page.loadAsync();
    }
    pagesScanned++;
    const matches = collectComponentNodes(page);
    for (const node of matches) {
      const parentIsSet = node.parent?.type === "COMPONENT_SET";
      if (query) {
        const nameMatches = node.name.toLowerCase().includes(query);
        const parentNameMatches =
          node.type === "COMPONENT" &&
          parentIsSet &&
          node.parent !== null &&
          typeof node.parent.name === "string" &&
          node.parent.name.toLowerCase().includes(query);
        if (!nameMatches && !parentNameMatches) {
          continue;
        }
      }
      if (node.type === "COMPONENT_SET") {
        if (includeComponentSets) {
          if (componentSets.length >= limit) {
            truncated = true;
            if (bothCapsReached()) break;
            continue;
          }
          componentSets.push({
            id: node.id,
            name: node.name,
            key: "key" in node ? node.key : null,
            pageId: page.id,
            pageName: page.name,
          });
        }
        continue;
      }
      if (components.length >= limit) {
        truncated = true;
        if (bothCapsReached()) {
          break;
        }
        continue;
      }
      const vp = safeReadVariantProperties(node);
      components.push({
        id: node.id,
        name: node.name,
        key: "key" in node ? node.key : null,
        pageId: page.id,
        pageName: page.name,
        componentSetId: parentIsSet && node.parent ? node.parent.id : null,
        variantProperties: vp.variantProperties ?? null,
        ...(vp.variantPropertiesError ? { variantPropertiesError: vp.variantPropertiesError } : {}),
      });
    }
  }

  return {
    count: components.length,
    truncated,
    pagesScanned,
    totalPages: pages.length,
    componentSets,
    components,
  };
};
