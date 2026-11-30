import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  OneToOne,
  OneToMany,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Usuario } from './Usuario';
import { Departamento } from './Departamento';
import { RecordAsistencia } from './RecordAsistencia';
import { HorarioTrabajo } from './HorarioTrabajo';
import { Grupo } from './Grupo';

@Entity('empleado')
export class Empleado {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  nombre!: string;

  @Column()
  apellido!: string;

  @Column({ nullable: true })
  cargo!: string;

  @Column({ nullable: true })
  foto_perfil?: string;

  @Column({ nullable: true })
  telefono!: string;

  @Column({ default: 'activo' })
  estado!: string;

  @Column({ type: 'date', nullable: true })
  fecha_ingreso?: string;

  @Column({ type: 'int', default: 15 })
  dias_vacaciones_anuales!: number;

  // Saldo de vacaciones ya acumulado (por antigüedad previa) al momento de
  // activar el cálculo automático, o tras un ajuste manual de contabilidad.
  // El cálculo en vivo parte de aquí y sigue sumando día a día desde
  // vacaciones_saldo_base_fecha (ver SolicitudService.calcularSaldoVacaciones).
  @Column({ type: 'numeric', precision: 6, scale: 2, default: 0 })
  vacaciones_saldo_base!: number;

  @Column({ type: 'date', nullable: true })
  vacaciones_saldo_base_fecha?: string;

  // Fecha ('YYYY-MM-DD') del último recordatorio de "no has iniciado tu jornada"
  // enviado por Telegram (al propio técnico); evita mandarlo varias veces el mismo día.
  @Column({ type: 'date', nullable: true })
  ultimo_recordatorio_no_inicio?: string;

  // Fecha ('YYYY-MM-DD') de la última vez que se escaló al líder/admin porque
  // el técnico seguía sin marcar entrada 30 min después de su propio recordatorio.
  @Column({ type: 'date', nullable: true })
  ultimo_recordatorio_no_inicio_lider?: string;

  // true para personal que marca asistencia en un reloj biométrico físico de
  // oficina (no por esta app): no deben aparecer en cumplimiento de reportes,
  // conteos de presentes/ausentes, ni recibir recordatorios de check-in —
  // solo usan el módulo de Trámites (permisos, saldo de vacaciones).
  @Column({ default: false })
  solo_tramites!: boolean;

  // false para quien no trabaja sábados (líderes/admin): el sábado no cuenta
  // al calcular días de vacaciones/permisos. true (default) para el resto,
  // donde el sábado cuenta como día completo.
  @Column({ default: true })
  trabaja_sabado!: boolean;

  // true solo para cuentas que no deben aparecer nunca como falta aunque se
  // les olvide marcar (ej. el propio admin/desarrollador): si no hay registro
  // de asistencia ese día, el sistema le crea uno automático al final del día.
  @Column({ default: false })
  asistencia_automatica!: boolean;

  @Column()
  usuario_id!: number;

  @Column()
  departamento_id!: number;

  @Column({ nullable: true })
  grupo_id?: number;

  @OneToOne(() => Usuario, (usuario) => usuario.empleado)
  @JoinColumn({ name: 'usuario_id' })
  usuario!: Usuario;

  @ManyToOne(() => Departamento, (depto) => depto.empleados)
  @JoinColumn({ name: 'departamento_id' })
  departamento!: Departamento;

  @ManyToOne(() => Grupo, (grupo) => grupo.empleados, { nullable: true })
  @JoinColumn({ name: 'grupo_id' })
  grupo?: Grupo;

  @OneToMany(() => RecordAsistencia, (record) => record.empleado)
  records!: RecordAsistencia[];

  @OneToMany(() => HorarioTrabajo, (horario) => horario.empleado)
  horarios!: HorarioTrabajo[];

  @CreateDateColumn()
  created_at!: Date;

  @UpdateDateColumn()
  updated_at!: Date;
}
