# Instrucciones para agentes - JobScraper

## Estado actual de los cambios (--api-key)

### Cambios completados
Los siguientes archivos fueron modificados para implementar el flag `--api-key` y el campo de entrada en la GUI:

1. **`crates/app/src/cli.rs`**
   - Se agregó `--api-key <clave>` al texto de ayuda (línea 23)
   - Se agregó campo `api_key: Option<String>` al struct `Cli`
   - Se actualizó `llm_config()` para que acepte la API key del CLI
   - Se agregó parsing del argumento `--api-key` en `parse_args()`

2. **`crates/app/src/gui/mod.rs`**
   - Se agregó campo `api_key_text: String` al struct `App`
   - Se actualizó `App::new()` para cargar la API key desde la base de datos (`llm_api_key`) o del CLI
   - Se actualizó `on_exit()` para persistir el API key en la base de datos

3. **`crates/app/src/gui/search_tab.rs`**
   - Se agregó sección "Configuración IA" con campo de texto para API key
   - Muestra mensaje explicativo sobre cómo funciona la persistencia
   - Botón "Guardar" para actualizar la configuración de IA

### Base URL actualizada
- **Antes:** `http://localhost:3001/v1`
- **Ahora:** `http://localhost:31415/v1` (FreeLLMAPI default)

### Persistencia
- La API key se almacena en la tabla `settings` con la clave `llm_api_key`
- El valor se persiste automáticamente al cerrar la aplicación
- Prioridad de carga: CLI > BD > vacío

### Build verificado
- `cargo check --workspace` ✓
- `cargo build --release --workspace` ✓

### Commit push
Los cambios fueron subidos al commit `c24d5ea` en GitHub: https://github.com/GuruGuruGuru12/Job-RAADAR

## Próximos pasos sugeridos

### Pendientes de implementar (opcionales)
1. **Template por defecto para CV:** El requerimiento menciona establecer `2025-template_bullet.docx` como template de importación por defecto. Necesaria investigación en `crates/core/src/cv/` para implementarlo.

2. **Validación de API key:** Agregar validación visual (indicador de estado) cuando la API key es inválida o está vacía.

3. **Soporte para base URL configurable:** Permitir cambiar la URL de FreeLLMAPI desde la GUI (hoy solo se puede desde CLI).

4. **Cifrado de API key:** Considerar cifrar la API key en la base de datos para mayor seguridad.

### Estructura del proyecto
```
crates/app/src/
  ├── cli.rs           # Argumentos de línea de comandos
  ├── gui/
  │   ├── mod.rs       # Estado principal de la GUI
  │   ├── cv_tab.rs    # Pestaña de CV
  │   ├── jobs_tab.rs  # Pestaña de ofertas
  │   ├── search_tab.rs # Pestaña de búsqueda
  │   └── theme.rs     # Definiciones de tema
  ├── main.rs          # Punto de entrada
  └── orchestrator.rs  # Orquestador de scraping
```

### Tecnologías clave
- **GUI:** egui 0.31
- **Base de datos:** SQLite (rusqlite)
- **LLM:** FreeLLMAPI (compatible OpenAI)
- **Scrapers:** Python/Playwright (Laborum, Bumeran, Indeed)

## Comandos útiles
```bash
# Compilar en modo desarrollo
cargo check --workspace

# Build release
cargo build --release --workspace

# Ejecutar tests
cargo test --workspace

# Ejecutar con API key
cargo run --release -- --api-key "sk-xxx" --db jobs.db

# Ver ayuda
cargo run --release -- --help
```