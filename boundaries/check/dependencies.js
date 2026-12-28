function packageBaseName(specifier) {
  if (specifier.startsWith("@")) {
    return specifier.split("/").slice(0, 2).join("/");
  }
  return specifier.split("/")[0] ?? specifier;
}

function checkBundledExternal(pkgName, pkgRule, pkgJson, allWorkspace, declaredExternalBases, allPackages, problems) {
  const bundled = pkgRule.bundledExternal ?? [];
  if (bundled.length === 0) {
    return new Set();
  }
  const otherWorkspaceExternalBases = new Set(
    Object.entries(allPackages)
      .filter(([otherName]) => otherName !== pkgName)
      .flatMap(([, otherRule]) => otherRule.external.map(packageBaseName))
  );
  const pkgDeps = pkgJson.dependencies ?? {};
  const bundledSet = new Set();
  for (const dep of bundled) {
    bundledSet.add(dep);
    if (dep !== packageBaseName(dep)) {
      problems.push(`${pkgName}: bundledExternal entry "${dep}" must be a bare package name, not a subpath`);
    }
    if (declaredExternalBases.has(dep)) {
      problems.push(`${pkgName}: bundledExternal entry ${dep} duplicates external`);
    }
    if (allWorkspace.has(dep)) {
      problems.push(
        `${pkgName}: bundledExternal entry ${dep} is a workspace dependency; declare it in dependsOn instead`
      );
    } else if (!Object.hasOwn(pkgDeps, dep)) {
      problems.push(`${pkgName}: bundledExternal entry ${dep} is not in package.json dependencies`);
    } else if (!otherWorkspaceExternalBases.has(dep)) {
      problems.push(`${pkgName}: bundledExternal entry ${dep} is not declared in external of any workspace package`);
    }
  }
  return bundledSet;
}

export function checkPackageDeps(pkgName, pkgRule, pkgJson, allPackages, problems) {
  const isWorkspaceDep = (name, version) =>
    Object.hasOwn(allPackages, name) || (typeof version === "string" && version.startsWith("workspace:"));
  const runtimeRaw = {
    ...pkgJson.dependencies,
    ...pkgJson.peerDependencies,
    ...pkgJson.optionalDependencies
  };
  const allRaw = { ...runtimeRaw, ...pkgJson.devDependencies };
  const declaredWorkspace = new Set(pkgRule.dependsOn.map((dep) => dep.package));
  const runtimeWorkspace = new Set(
    Object.entries(runtimeRaw)
      .filter(([name, version]) => isWorkspaceDep(name, version))
      .map(([name]) => name)
  );
  const allWorkspace = new Set(
    Object.entries(allRaw)
      .filter(([name, version]) => isWorkspaceDep(name, version))
      .map(([name]) => name)
  );
  // Runtime workspace deps must appear in dependsOn; test-only devDependencies stay out of dependsOn while
  // type-only or bundled devDependencies declared in dependsOn are accepted via allWorkspace.
  for (const dep of runtimeWorkspace) {
    if (!declaredWorkspace.has(dep)) {
      problems.push(`${pkgName}: package.json declares workspace dependency ${dep} missing from dependsOn`);
    }
  }
  for (const dep of declaredWorkspace) {
    if (!allWorkspace.has(dep)) {
      problems.push(`${pkgName}: dependsOn declares ${dep} missing from package.json workspace dependencies`);
    }
  }

  const runtimeExternal = new Set(Object.keys(runtimeRaw).filter((name) => !allWorkspace.has(name)));
  const allExternal = new Set(Object.keys(allRaw).filter((name) => !allWorkspace.has(name)));
  const declaredExternalBases = new Set(pkgRule.external.map(packageBaseName));
  const bundledExternalSet = checkBundledExternal(
    pkgName,
    pkgRule,
    pkgJson,
    allWorkspace,
    declaredExternalBases,
    allPackages,
    problems
  );
  for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
    if (!allWorkspace.has(dep) && !declaredExternalBases.has(dep) && !bundledExternalSet.has(dep)) {
      problems.push(`${pkgName}: package.json dependency ${dep} is not covered by external`);
    }
  }
  // Private packages may be bundled into a published shell that carries runtime deps, so devDependencies suffice.
  const backedExternal = pkgJson.private === true ? allExternal : runtimeExternal;
  const backingFields =
    pkgJson.private === true
      ? "dependencies/devDependencies/peerDependencies/optionalDependencies"
      : "dependencies/peerDependencies/optionalDependencies";
  for (const base of declaredExternalBases) {
    if (!backedExternal.has(base)) {
      problems.push(`${pkgName}: external references ${base} which is not in ${backingFields}`);
    }
  }
}
