import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormControl, FormGroup, FormGroupDirective, NgForm, ReactiveFormsModule, Validators } from '@angular/forms';
import { ErrorStateMatcher } from '@angular/material/core';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { SolicitudService, SaldoVacaciones } from '../../../services/solicitud.service';

const TIPOS_QUE_REQUIEREN_FOTO = ['cita_medica_programada', 'enfermedad'];

// Por defecto Material marca un campo en rojo apenas se toca (blur) aunque el
// usuario nunca haya intentado enviar el formulario, lo que en este formulario
// se sentía como si ya estuviera "mal" desde el inicio. Con este matcher solo
// se muestra el error después de un intento de envío fallido.
class MostrarErrorAlEnviar implements ErrorStateMatcher {
  constructor(private intentoEnvio: () => boolean) {}

  isErrorState(control: FormControl | null, form: FormGroupDirective | NgForm | null): boolean {
    return !!(control && control.invalid && this.intentoEnvio());
  }
}

@Component({
  selector: 'app-crear-solicitud',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatDatepickerModule,
    MatNativeDateModule,
    MatSelectModule,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
  ],
  template: `
    <div class="crear-solicitud-container">
      <div class="form-wrapper">
        <div class="form-header">
          <mat-icon class="header-icon">post_add</mat-icon>
          <div class="header-text">
            <h2>Crear Nueva Solicitud</h2>
            <p>Solicita vacaciones, reposición o cita médica</p>
          </div>
        </div>

        <form [formGroup]="formulario" (ngSubmit)="onSubmit()" class="solicitud-form">
          <div class="form-section">
            <h3 class="section-title">Informacion de la Solicitud</h3>
            
            <div class="form-grid-2">
              <mat-form-field appearance="fill" class="full-width">
                <mat-label>Tipo de Solicitud</mat-label>
                <mat-select formControlName="tipo" required [errorStateMatcher]="matcher" (selectionChange)="onTipoChange($event.value)">
                  <mat-option value="vacaciones">Vacaciones</mat-option>
                  <mat-option value="permiso_personal">Permiso Personal</mat-option>
                  <mat-option value="motivo_familiar">Motivo Familiar</mat-option>
                  <mat-option value="cita_medica_programada">Cita Médica Programada</mat-option>
                  <mat-option value="cita_medica_emergencia">Cita Médica de Emergencia</mat-option>
                  <mat-option value="enfermedad">Enfermedad</mat-option>
                  <mat-option value="estudios_academicos">Estudios / Actividades Académicas</mat-option>
                  <mat-option value="cumpleanos">Cumpleaños</mat-option>
                  <mat-option value="fidelidad">Fidelidad</mat-option>
                  <mat-option value="ausencia">Reposición</mat-option>
                </mat-select>
                <mat-error>Selecciona un tipo de solicitud</mat-error>
                <mat-hint *ngIf="formulario.get('tipo')?.value === 'vacaciones' && saldoVacaciones">
                  Te quedan {{ saldoVacaciones.diasDisponibles }} de {{ saldoVacaciones.cupoAnual }} días este {{ saldoVacaciones.anio }}
                </mat-hint>
                <mat-hint *ngIf="formulario.get('tipo')?.value === 'cumpleanos' || formulario.get('tipo')?.value === 'fidelidad'">
                  Beneficio de la empresa: no se descuenta de tus días de vacaciones
                </mat-hint>
              </mat-form-field>

              <!-- Los días ya no se escriben a mano en ningún tipo de trámite: se
                   calculan solos a partir del rango de fechas, según la regla de
                   la empresa — así nunca quedan descuadrados con las fechas elegidas. -->
              <mat-form-field appearance="fill" class="full-width">
                <mat-label>Dias Solicitados</mat-label>
                <input matInput type="text" [value]="calculandoDias ? 'Calculando...' : formulario.get('dias_solicitados')?.value" readonly />
              </mat-form-field>
            </div>

            <div class="form-grid-2">
              <mat-form-field appearance="fill" class="full-width">
                <mat-label>Fecha de Inicio</mat-label>
                <input
                  matInput
                  [matDatepicker]="picker1"
                  formControlName="fecha_inicio"
                  required
                  [errorStateMatcher]="matcher"
                  (dateChange)="actualizarDias()"
                />
                <mat-datepicker-toggle matSuffix [for]="picker1"></mat-datepicker-toggle>
                <mat-datepicker #picker1></mat-datepicker>
                <mat-error>Selecciona una fecha de inicio</mat-error>
              </mat-form-field>

              <mat-form-field appearance="fill" class="full-width">
                <mat-label>Fecha de Fin</mat-label>
                <input
                  matInput
                  [matDatepicker]="picker2"
                  formControlName="fecha_fin"
                  placeholder="Hasta..."
                  required
                  [errorStateMatcher]="matcher"
                  (dateChange)="actualizarDias()"
                />
                <mat-datepicker-toggle matSuffix [for]="picker2"></mat-datepicker-toggle>
                <mat-datepicker #picker2></mat-datepicker>
                <mat-error>Selecciona una fecha de fin</mat-error>
              </mat-form-field>
            </div>
          </div>

          <div class="form-section">
            <h3 class="section-title">Detalles</h3>
            
            <mat-form-field appearance="fill" class="full-width">
              <mat-label>Motivo *</mat-label>
              <input matInput formControlName="motivo" placeholder="Ej: Descanso, viaje, asuntos personales" />
              <mat-hint align="end">{{ formulario.get('motivo')?.value?.length || 0 }}/100</mat-hint>
            </mat-form-field>
          </div>

          <!-- Comprobante: obligatorio para cita médica programada (en la de
               emergencia no hay tiempo de tomar la foto antes de ir) y para
               enfermedad (foto de la suspensión emitida por el IGSS); para
               el resto de trámites es opcional (ej. cita de IGSS, constancia) -->
          <div class="form-section" *ngIf="formulario.get('tipo')?.value">
            <h3 class="section-title">
              {{ tituloComprobante }}
              <span class="opcional-tag" *ngIf="!comprobanteRequerido">(opcional)</span>
            </h3>

            <div class="foto-section">
              <div class="foto-preview" *ngIf="previewFoto">
                <img [src]="previewFoto" alt="Comprobante" class="preview-img" />
              </div>
              <p class="foto-nombre" *ngIf="fotoCapturada && !previewFoto">{{ fotoCapturada.name }}</p>
              <input type="file" #fotoInput accept="image/*,application/pdf" (change)="onFotoSeleccionada($event)" style="display: none" />
              <button type="button" mat-stroked-button color="primary" (click)="fotoInput.click()" class="foto-btn">
                <mat-icon>attach_file</mat-icon>
                {{ fotoCapturada ? 'Cambiar archivo' : 'Adjuntar archivo' }}
              </button>
              <p class="foto-error" *ngIf="!fotoCapturada && intentoEnvio && comprobanteRequerido">
                {{ formulario.get('tipo')?.value === 'enfermedad' ? 'Debes adjuntar una foto de la suspensión médica' : 'Debes adjuntar una foto del comprobante de la cita' }}
              </p>
            </div>
          </div>

          <div class="info-box">
            <mat-icon>info</mat-icon>
            <div>
              <strong>Informacion importante:</strong>
              <ul>
                <li>Las solicitudes deben ser aprobadas por el administrador</li>
                <li>Recibiras una notificacion cuando sea procesada</li>
                <li>Completa todos los campos requeridos (*)</li>
              </ul>
            </div>
          </div>

          <div class="button-group">
            <button mat-raised-button color="accent" type="submit" [disabled]="!formulario.valid || loading" class="btn-submit">
              <mat-icon *ngIf="!loading">send</mat-icon>
              <mat-spinner *ngIf="loading" diameter="20"></mat-spinner>
              {{ loading ? 'Enviando...' : 'Crear Solicitud' }}
            </button>
            <button mat-stroked-button type="button" (click)="onCancel()" class="btn-cancel">
              <mat-icon>close</mat-icon> Cancelar
            </button>
          </div>
        </form>
      </div>
    </div>
  `,
  styles: [`
    .crear-solicitud-container {
      padding: 20px;
      background: #0b1710;
      min-height: 100vh;

      // Repintado de Material vía sus propias variables (campos del
      // formulario, selects, datepicker toggle): más confiable que pelear
      // con la especificidad de sus clases internas. Antes el texto escrito
      // quedaba casi negro (el valor por defecto del tema es
      // rgba(0,0,0,.87), pensado para fondo claro).
      --mdc-filled-text-field-container-color: #10200f;
      --mdc-filled-text-field-label-text-color: #8fa98f;
      --mdc-filled-text-field-hover-label-text-color: #8fa98f;
      --mdc-filled-text-field-focus-label-text-color: #94c120;
      --mdc-filled-text-field-input-text-color: #e7f0e5;
      --mdc-filled-text-field-input-text-placeholder-color: #6b8a6b;
      --mdc-filled-text-field-active-indicator-color: rgba(255, 255, 255, 0.3);
      --mdc-filled-text-field-hover-active-indicator-color: rgba(255, 255, 255, 0.5);
      --mdc-filled-text-field-focus-active-indicator-color: #94c120;
      --mat-form-field-enabled-select-arrow-color: #8fa98f;
      --mat-form-field-focus-select-arrow-color: #94c120;
      --mat-select-enabled-trigger-text-color: #e7f0e5;
      --mat-select-enabled-arrow-color: #8fa98f;
      --mat-select-placeholder-text-color: #6b8a6b;
      --mat-datepicker-toggle-icon-color: #8fa98f;
      --mat-datepicker-toggle-active-state-icon-color: #94c120;
    }
    .form-wrapper {
      max-width: 700px;
      margin: 0 auto;
      background: #182d19;
      border-radius: 8px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
      overflow: hidden;
    }
    .form-header {
      background: linear-gradient(135deg, #2b8a3e 0%, #1a5a2a 100%);
      color: white;
      padding: 32px 24px;
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .header-icon {
      width: 48px;
      height: 48px;
      background: rgba(255, 255, 255, 0.2);
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 24px;
    }
    .header-text h2 {
      margin: 0;
      font-size: 22px;
      font-weight: 600;
    }
    .header-text p {
      margin: 4px 0 0;
      font-size: 13px;
      opacity: 0.9;
    }
    .solicitud-form {
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 24px;
    }
    .form-section {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .section-title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
      color: #94c120;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .form-grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }
    .full-width {
      width: 100%;
    }
    .foto-section {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 10px;
    }
    .foto-preview {
      .preview-img {
        max-width: 200px;
        max-height: 200px;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.15);
        display: block;
      }
    }
    .foto-error {
      margin: 0;
      color: #ff6b6b;
      font-size: 12px;
    }
    .foto-nombre {
      margin: 0;
      color: #c3d4c0;
      font-size: 12px;
    }
    .opcional-tag {
      color: #8fa98f;
      font-weight: 400;
      text-transform: none;
      letter-spacing: normal;
    }
    .info-box {
      background: rgba(148, 193, 32, 0.1);
      border-radius: 6px;
      padding: 12px 16px;
      display: flex;
      gap: 12px;
    }
    .info-box mat-icon {
      color: #94c120;
      flex-shrink: 0;
      font-size: 20px;
      width: 20px;
      height: 20px;
    }
    .info-box strong {
      display: block;
      color: #94c120;
      margin-bottom: 6px;
      font-size: 13px;
    }
    .info-box ul {
      margin: 0;
      padding-left: 18px;
      font-size: 12px;
      color: #c3d4c0;
      line-height: 1.5;
    }
    .info-box li {
      margin-bottom: 3px;
    }
    .button-group {
      display: flex;
      gap: 12px;
      margin-top: 16px;
      justify-content: flex-end;
    }
    .btn-submit {
      background: linear-gradient(135deg, #2b8a3e 0%, #1a5a2a 100%);
      color: white;
      min-width: 140px;
      font-weight: 600;
      font-size: 14px;
    }
    .btn-cancel {
      border-color: rgba(255, 255, 255, 0.2);
      color: #8fa98f;
      min-width: 100px;
      font-size: 14px;
    }
    mat-spinner {
      display: inline-block;
    }
    // Acotado a este componente: un ::ng-deep sin selector delante afecta
    // TODO mat-form-field "fill" de la app, no solo el de este formulario.
    .crear-solicitud-container ::ng-deep {
      .mat-mdc-form-field-fill .mat-mdc-text-field-wrapper {
        background-color: #10200f;
      }
      .mat-mdc-form-field-fill.mat-focused .mat-mdc-text-field-wrapper {
        background-color: #152a16;
      }
      .mat-mdc-form-field-label,
      .mat-mdc-select-value,
      input.mat-mdc-input-element,
      textarea.mat-mdc-input-element {
        color: #e7f0e5;
      }
      .mat-mdc-select-arrow,
      .mat-datepicker-toggle-default-icon {
        color: #8fa98f;
      }
    }
    @media (max-width: 600px) {
      .crear-solicitud-container {
        padding: 0;
      }
      .form-wrapper {
        max-width: none;
        border-radius: 0;
        box-shadow: none;
      }
      .form-header {
        padding: 20px 16px;
      }
      .solicitud-form {
        padding: 16px;
      }
      .form-grid-2 {
        grid-template-columns: 1fr;
      }
      .button-group {
        flex-direction: column;
      }
      .button-group button {
        width: 100%;
      }
    }
  `],
})
export class CrearSolicitudComponent {
  formulario: FormGroup;
  loading = false;
  saldoVacaciones: SaldoVacaciones | null = null;
  intentoEnvio = false;
  matcher = new MostrarErrorAlEnviar(() => this.intentoEnvio);
  fotoCapturada: File | null = null;
  previewFoto: string | null = null;
  calculandoDias = false;

  constructor(
    private fb: FormBuilder,
    private solicitudService: SolicitudService,
    private snackBar: MatSnackBar,
  ) {
    this.formulario = this.fb.group({
      tipo: ['', Validators.required],
      fecha_inicio: ['', Validators.required],
      fecha_fin: ['', Validators.required],
      dias_solicitados: [0, [Validators.required, Validators.min(0.5)]],
      motivo: [''],
    });
  }

  onTipoChange(tipo: string): void {
    if (tipo === 'vacaciones' && !this.saldoVacaciones) {
      this.solicitudService.obtenerMiSaldoVacaciones().subscribe({
        next: (saldo) => (this.saldoVacaciones = saldo),
        error: () => {},
      });
    }
    this.actualizarDias();
  }

  /** Recalcula "Días Solicitados", para cualquier tipo, a partir del rango de fechas elegido */
  actualizarDias(): void {
    const fechaInicio = this.formulario.get('fecha_inicio')?.value;
    const fechaFin = this.formulario.get('fecha_fin')?.value;
    if (!fechaInicio || !fechaFin) {
      this.formulario.get('dias_solicitados')?.setValue(0);
      return;
    }

    const aYYYYMMDD = (valor: Date | string): string => {
      const fecha = valor instanceof Date ? valor : new Date(valor);
      return `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}-${String(fecha.getDate()).padStart(2, '0')}`;
    };

    this.calculandoDias = true;
    this.solicitudService.calcularDias(aYYYYMMDD(fechaInicio), aYYYYMMDD(fechaFin)).subscribe({
      next: (dias) => {
        this.formulario.get('dias_solicitados')?.setValue(dias);
        this.calculandoDias = false;
      },
      error: () => {
        this.calculandoDias = false;
      },
    });
  }

  /** Título de la sección de comprobante según el tipo de trámite elegido */
  get tituloComprobante(): string {
    const tipo = this.formulario.get('tipo')?.value;
    if (tipo === 'enfermedad') return 'Comprobante de la suspensión';
    if (tipo === 'cita_medica_programada') return 'Comprobante de la cita';
    return 'Comprobante (opcional)';
  }

  get comprobanteRequerido(): boolean {
    return TIPOS_QUE_REQUIEREN_FOTO.includes(this.formulario.get('tipo')?.value);
  }

  onFotoSeleccionada(event: any): void {
    const archivo = event.target.files?.[0];
    if (!archivo) return;

    if (!archivo.type.startsWith('image/') && archivo.type !== 'application/pdf') {
      this.snackBar.open('Solo se permiten imágenes o PDF', 'Cerrar', { duration: 3000 });
      return;
    }

    this.fotoCapturada = archivo;

    if (archivo.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        this.previewFoto = e.target.result;
      };
      reader.readAsDataURL(archivo);
    } else {
      this.previewFoto = null;
    }
  }

  onSubmit() {
    this.intentoEnvio = true;
    const tipo = this.formulario.get('tipo')?.value;
    const fotoRequerida = TIPOS_QUE_REQUIEREN_FOTO.includes(tipo) && !this.fotoCapturada;

    if (!this.formulario.valid || fotoRequerida) {
      this.snackBar.open('Por favor completa todos los campos requeridos', 'Cerrar', {
        duration: 3000,
        horizontalPosition: 'end',
        verticalPosition: 'bottom',
      });
      return;
    }

    this.loading = true;
    console.log('📝 [CrearSolicitud] Enviando solicitud...', this.formulario.value);

    this.solicitudService.crearSolicitud(this.formulario.value, this.fotoCapturada).subscribe({
      next: (data) => {
        console.log('✅ [CrearSolicitud] Solicitud creada. Datos devueltos:', data);

        this.snackBar.open('Solicitud creada exitosamente', 'Cerrar', {
          duration: 3000,
          horizontalPosition: 'end',
          verticalPosition: 'bottom',
          panelClass: ['success-snackbar'],
        });

        this.formulario.reset();
        this.fotoCapturada = null;
        this.previewFoto = null;
        this.intentoEnvio = false;
        this.loading = false;
      },
      error: (error) => {
        console.error('❌ [CrearSolicitud] Error:', error);
        this.snackBar.open(
          error.error?.mensaje || 'Error al crear la solicitud',
          'Cerrar',
          {
            duration: 3000,
            horizontalPosition: 'end',
            verticalPosition: 'bottom',
          },
        );
        this.loading = false;
      },
    });
  }

  onCancel() {
    if (this.formulario.dirty) {
      if (confirm('Estás seguro? Se perderán los cambios')) {
        this.formulario.reset();
        this.intentoEnvio = false;
        this.fotoCapturada = null;
        this.previewFoto = null;
      }
    } else {
      this.formulario.reset();
      this.intentoEnvio = false;
      this.fotoCapturada = null;
      this.previewFoto = null;
    }
  }
}
