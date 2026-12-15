# Linha de comando

Inicie o MAO com `bun start`. Em uma instalação nova, `MAO_CONTAINER_RUNTIME` aceita `local` (padrão), `podman` ou `kiri`. Use `runtime doctor` para verificar o ambiente escolhido. A opção `--image` se aplica somente a contêineres.

Use `MAO_CHROME_EXECUTABLE` para indicar o caminho do navegador. Defina `MAO_CHROME_MAJOR` apenas se precisar fixar a versão principal.

Use o mesmo diretório de trabalho e o mesmo `FACTORY_ROOT`. Estes comandos mostram o estado local e as opções disponíveis.

```bash
bun run factory status
bun run factory runtime doctor
bun run factory --help
bun run factory storage --help
```

## Guias detalhados

[English](../en/cli.md) · [简体中文](../zh-CN/cli.md)

[Guia da fábrica](README.md) · [Página do projeto](../../README_pt-BR.md)
